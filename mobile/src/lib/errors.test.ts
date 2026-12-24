// node --test --experimental-strip-types src/lib/errors.test.ts  (npm test)
import assert from "node:assert/strict";
import { test } from "node:test";
import { GENERIC_MESSAGE, OFFLINE_MESSAGE, TIMEOUT_MESSAGE, isNetworkError, userMessage } from "./errors.ts";

test("the sign-in error from the device screenshot (2026-10-24) becomes the offline message", () => {
  const e = new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "cognito-idp.us-east-1.amazonaws.com": No address associated with hostname');
  assert.equal(isNetworkError(e), true);
  assert.equal(userMessage(e), OFFLINE_MESSAGE);
});

test("other network failures across platforms", () => {
  for (const m of ["Network request failed", "Network error", "Failed to fetch", "java.net.ConnectException: Failed to connect", "SSLHandshakeException: Chain validation failed", "The Internet connection appears to be offline.", "getaddrinfo ENOTFOUND api", "Could not connect to the server."]) {
    assert.equal(userMessage(new Error(m)), OFFLINE_MESSAGE, m);
  }
  assert.equal(userMessage({ code: "NetworkError", message: "x" }), OFFLINE_MESSAGE);
});

test("timeouts", () => {
  assert.equal(userMessage(new Error("java.net.SocketTimeoutException: timeout")), TIMEOUT_MESSAGE);
});

test("known codes use their own text; readable server messages pass through", () => {
  assert.equal(userMessage({ code: "NotAuthorizedException", message: "Incorrect username or password." }, { NotAuthorizedException: "Incorrect email or password." }), "Incorrect email or password.");
  assert.equal(userMessage(new Error("An account with this email already exists.")), "An account with this email already exists.");
});

test("raw platform or programmer text is never shown", () => {
  for (const m of ["TypeError: undefined is not a function", "Cannot read property 'charAt' of undefined", "com.facebook.react.common.JavascriptException: boom", '{"error":"x"}', "500", "Error", ""]) {
    assert.equal(userMessage(new Error(m)), GENERIC_MESSAGE, JSON.stringify(m));
  }
  assert.equal(userMessage(null), GENERIC_MESSAGE);
  assert.equal(userMessage("x".repeat(400)), GENERIC_MESSAGE);
});
