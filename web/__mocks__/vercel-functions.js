function waitUntil(promise) {
  if (promise && typeof promise.then === "function") {
    promise.catch(() => undefined);
  }
}

module.exports = { waitUntil };
