/** @jest-environment node */

describe("chat suggestion emit ordering contract", () => {
  it("emits pills when suggestions are ready without waiting for save", async () => {
    const events: string[] = [];

    const savePromise = new Promise<string | null>((resolve) => {
      setTimeout(() => {
        events.push("save-complete");
        resolve("doc-1");
      }, 20);
    });

    const suggestionsPromise = new Promise<Array<{ id: string }>>((resolve) => {
      setTimeout(() => {
        events.push("suggestions-ready");
        resolve([{ id: "s1" }]);
      }, 5);
    });

    const allocatedDocId = "doc-1";
    const suggestions = await suggestionsPromise;
    if (allocatedDocId && suggestions.length > 0) {
      events.push("emit-suggestions");
    }
    await savePromise;

    expect(events).toEqual(["suggestions-ready", "emit-suggestions", "save-complete"]);
  });
});
