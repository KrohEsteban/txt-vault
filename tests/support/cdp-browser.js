"use strict";

// Minimal Chrome DevTools Protocol driver for the headless smoke test. It speaks
// the protocol over node's global WebSocket, launches the browser on about:blank
// and attaches to a fresh page before any navigation, so load-time errors are
// observed. No npm dependency, no console output: failures are thrown.

const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const LAUNCH_TIMEOUT_MS = 20000;
const DIALOG_TIMEOUT_MS = 20000;
const WAIT_TIMEOUT_MS = 15000;
const CLOSE_GRACE_MS = 5000;
const STDERR_TAIL_LINES = 20;

const BROWSER_ARGS = [
  "--headless=new",
  "--remote-debugging-port=0",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--no-pings",
  "--disable-sync",
  "--metrics-recording-only",
  "--mute-audio",
  "--hide-scrollbars",
];

function tail(lines) {
  return lines.slice(-STDERR_TAIL_LINES).join("\n");
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

async function launchChromium(options) {
  const settings = options || {};
  const bin = settings.bin || "/usr/bin/chromium";
  const timeoutMs = settings.timeoutMs || LAUNCH_TIMEOUT_MS;
  const tmpDir = mkdtempSync(join(tmpdir(), "txt-vault-smoke-"));
  const args = BROWSER_ARGS.concat(["--user-data-dir=" + tmpDir, "about:blank"]);
  const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
  const stderrLines = [];
  let buffer = "";

  const wsUrl = await new Promise(function (resolve, reject) {
    let settled = false;
    const timer = setTimeout(function () {
      fail(
        new Error(
          "chromium did not report a DevTools endpoint within " +
            timeoutMs +
            " ms; last stderr lines:\n" +
            (tail(stderrLines) || "(none)"),
        ),
      );
    }, timeoutMs);

    function fail(error) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGKILL");
      } catch (killError) {
        // The process is already gone; nothing left to clean up here.
      }
      rmSync(tmpDir, { recursive: true, force: true });
      reject(error);
    }

    function succeed(url) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(url);
    }

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", function (chunk) {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) {
        if (line === "") {
          continue;
        }
        stderrLines.push(line);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(line);
        if (match) {
          succeed(match[1]);
        }
      }
    });
    child.once("error", function (error) {
      fail(
        new Error(
          "could not start " + bin + ": " + error.message + "\nlast stderr lines:\n" +
            (tail(stderrLines) || "(none)"),
        ),
      );
    });
    child.once("exit", function (code, signal) {
      fail(
        new Error(
          bin +
            " exited before reporting a DevTools endpoint (code " +
            String(code) +
            ", signal " +
            String(signal) +
            "); last stderr lines:\n" +
            (tail(stderrLines) || "(none)"),
        ),
      );
    });
  });

  function waitForExit() {
    return new Promise(function (resolve) {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(function () {
        try {
          child.kill("SIGKILL");
        } catch (error) {
          resolve();
        }
      }, CLOSE_GRACE_MS);
      child.once("exit", function () {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.kill("SIGTERM");
      } catch (error) {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  async function close() {
    await waitForExit();
    rmSync(tmpDir, { recursive: true, force: true });
  }

  return { process: child, wsUrl: wsUrl, tmpDir: tmpDir, close: close };
}

function describeArgument(argument) {
  if (!argument) {
    return "";
  }
  if (typeof argument.value === "string") {
    return argument.value;
  }
  if (argument.value !== undefined) {
    return String(argument.value);
  }
  return argument.description || argument.type || "";
}

async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const handlers = [];
  const pending = new Map();
  const dialogWaiters = [];
  const dialogs = [];
  const errorRecords = [];
  const requestRecords = [];
  let nextId = 1;

  function sessionFilter(sessionId) {
    return sessionId === null || sessionId === undefined || sessionId === client.sessionId;
  }

  function discardDialog(sessionId) {
    client.send("Page.handleJavaScriptDialog", { accept: false }, sessionId || undefined).catch(
      function () {
        // An unanswerable dialog cannot be dismissed; the caller sees the dialog
        // record and the run is red, but nothing hangs waiting for it here.
      },
    );
  }

  function handleDialogOpening(message) {
    const params = message.params;
    const record = {
      type: params.type,
      message: params.message,
      sessionId: message.sessionId === undefined ? null : message.sessionId,
    };
    dialogs.push(record);
    if (dialogWaiters.length > 0) {
      const waiter = dialogWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(record);
      return;
    }
    discardDialog(message.sessionId);
  }

  function handleEvent(message) {
    if (!sessionFilter(message.sessionId)) {
      return;
    }
    const params = message.params || {};
    switch (message.method) {
      case "Page.javascriptDialogOpening":
        handleDialogOpening(message);
        break;
      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails || {};
        errorRecords.push({
          kind: "exception",
          text:
            (details.exception && details.exception.description) ||
            details.text ||
            "uncaught exception",
        });
        break;
      }
      case "Runtime.consoleAPICalled": {
        if (params.type !== "error") {
          break;
        }
        errorRecords.push({
          kind: "console",
          text: (params.args || []).map(describeArgument).join(" "),
        });
        break;
      }
      case "Log.entryAdded": {
        const entry = params.entry || {};
        if (entry.level !== "error") {
          break;
        }
        errorRecords.push({ kind: "log", text: entry.text || "" });
        break;
      }
      case "Network.requestWillBeSent": {
        requestRecords.push({
          requestId: params.requestId,
          url: (params.request && params.request.url) || "",
          frameId: params.frameId === undefined ? null : params.frameId,
          blockedReason: null,
          errorText: null,
        });
        break;
      }
      case "Network.loadingFailed": {
        let record = requestRecords.find(function (entry) {
          return entry.requestId === params.requestId;
        });
        if (!record) {
          record = {
            requestId: params.requestId,
            url: "",
            frameId: null,
            blockedReason: null,
            errorText: null,
          };
          requestRecords.push(record);
        }
        record.blockedReason = params.blockedReason === undefined ? null : params.blockedReason;
        record.errorText = params.errorText === undefined ? null : params.errorText;
        break;
      }
      default:
        break;
    }
    for (const handler of handlers) {
      handler(message);
    }
  }

  function dispatch(raw) {
    const message = JSON.parse(raw);
    if (Object.prototype.hasOwnProperty.call(message, "id")) {
      const entry = pending.get(message.id);
      if (!entry) {
        return;
      }
      pending.delete(message.id);
      if (message.error) {
        entry.reject(
          new Error(
            message.error.message +
              " (" + message.error.code + ", " + entry.method + ")",
          ),
        );
        return;
      }
      entry.resolve(message.result);
      return;
    }
    handleEvent(message);
  }

  function send(method, params, sessionId) {
    const id = nextId;
    nextId += 1;
    const message = { id: id, method: method, params: params || {} };
    const sid = sessionId === undefined ? client.sessionId : sessionId;
    if (sid) {
      message.sessionId = sid;
    }
    return new Promise(function (resolve, reject) {
      pending.set(id, { resolve: resolve, reject: reject, method: method });
      socket.send(JSON.stringify(message));
    });
  }

  async function evaluate(expression, options) {
    const settings = options || {};
    const result = await send(
      "Runtime.evaluate",
      {
        expression: expression,
        awaitPromise: settings.awaitPromise === undefined ? true : settings.awaitPromise,
        returnByValue: settings.returnByValue === undefined ? true : settings.returnByValue,
        userGesture: true,
      },
      settings.sessionId,
    );
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const description =
        (details.exception && details.exception.description) || details.text || "exception";
      throw new Error("evaluate failed: " + description + "\nexpression: " + expression);
    }
    return result.result ? result.result.value : undefined;
  }

  async function waitFor(expression, options) {
    const settings = options || {};
    const timeoutMs = settings.timeoutMs || WAIT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression, settings)) {
        return true;
      }
      await delay(50);
    }
    throw new Error(
      "timed out after " + timeoutMs + " ms waiting for: " + expression,
    );
  }

  function waitForDialog(timeoutMs) {
    return new Promise(function (resolve, reject) {
      const waiter = { resolve: resolve, reject: reject, timer: null };
      waiter.timer = setTimeout(function () {
        const index = dialogWaiters.indexOf(waiter);
        if (index >= 0) {
          dialogWaiters.splice(index, 1);
        }
        reject(new Error("no JavaScript dialog opened within " + timeoutMs + " ms"));
      }, timeoutMs);
      dialogWaiters.push(waiter);
    });
  }

  async function triggerAndAnswerDialog(expression, options) {
    const settings = options || {};
    const accept = Boolean(settings.accept);
    const expectation = waitForDialog(DIALOG_TIMEOUT_MS);
    // Deliberately not awaited: an evaluating expression that opens a dialog
    // blocks until the dialog is handled, so the answer must be sent first.
    const trigger = send(
      "Runtime.evaluate",
      {
        expression: expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      },
      settings.sessionId,
    );
    let record;
    try {
      record = await expectation;
    } catch (error) {
      trigger.catch(function () {
        // The evaluate either resolves later or was rejected; the dialog timeout
        // is the finding, so the trigger's fate is not reported twice.
      });
      throw error;
    }
    if (settings.expectMessage !== undefined && record.message !== settings.expectMessage) {
      await send("Page.handleJavaScriptDialog", { accept: false }, record.sessionId || undefined);
      await trigger.catch(function () {
        // The dialog was already dismissed; the assertion below is the finding.
      });
      throw new Error(
        "unexpected dialog message: " + JSON.stringify(record.message) +
          ", expected " + JSON.stringify(settings.expectMessage),
      );
    }
    await send("Page.handleJavaScriptDialog", { accept: accept }, record.sessionId || undefined);
    const result = await trigger;
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const description =
        (details.exception && details.exception.description) || details.text || "exception";
      throw new Error("evaluate failed: " + description + "\nexpression: " + expression);
    }
    return record;
  }

  const client = {
    sessionId: null,
    send: send,
    onEvent: function (handler) {
      handlers.push(handler);
      return function () {
        const index = handlers.indexOf(handler);
        if (index >= 0) {
          handlers.splice(index, 1);
        }
      };
    },
    evaluate: evaluate,
    waitFor: waitFor,
    triggerAndAnswerDialog: triggerAndAnswerDialog,
    injectOnNewDocument: function (source, options) {
      const settings = options || {};
      return send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: source },
        settings.sessionId,
      );
    },
    mainFrameId: async function (options) {
      const settings = options || {};
      const tree = await send("Page.getFrameTree", {}, settings.sessionId);
      return tree.frameTree.frame.id;
    },
    errors: function () {
      return errorRecords.slice();
    },
    resetErrors: function () {
      errorRecords.length = 0;
    },
    requests: function () {
      return requestRecords.slice();
    },
    resetRequests: function () {
      requestRecords.length = 0;
    },
    dialogCount: function () {
      return dialogs.length;
    },
    dialogs: function () {
      return dialogs.slice();
    },
    close: function () {
      try {
        socket.close();
      } catch (error) {
        // The socket is already closed; nothing to release.
      }
    },
  };

  await new Promise(function (resolve, reject) {
    socket.addEventListener("open", function () {
      resolve();
    });
    socket.addEventListener("message", function (event) {
      dispatch(String(event.data));
    });
    socket.addEventListener("error", function () {
      reject(new Error("could not connect to the CDP endpoint " + wsUrl));
    });
    socket.addEventListener("close", function () {
      for (const entry of pending.values()) {
        entry.reject(new Error("the CDP connection closed before the response arrived"));
      }
      pending.clear();
      for (const waiter of dialogWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("the CDP connection closed while waiting for a dialog"));
      }
    });
  });

  return client;
}

async function attachPage(client) {
  const created = await client.send("Target.createTarget", { url: "about:blank" });
  const attached = await client.send("Target.attachToTarget", {
    targetId: created.targetId,
    flatten: true,
  });
  const sessionId = attached.sessionId;
  client.sessionId = sessionId;
  await client.send("Page.enable", {}, sessionId);
  await client.send("Runtime.enable", {}, sessionId);
  await client.send("Log.enable", {}, sessionId);
  await client.send("Network.enable", {}, sessionId);
  await client.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  await client.send("Page.bringToFront", {}, sessionId);
  return { targetId: created.targetId, sessionId: sessionId };
}

module.exports = { launchChromium, connect, attachPage };
