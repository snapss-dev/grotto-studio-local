"use strict";
// Whether a newer Studio is out. The question goes to Grotto's website and says
// nothing about this computer or the person using it.
const RELEASE = "https://www.enterthegrotto.xyz/api/studio-local/release";
const DAY = 24 * 60 * 60 * 1000;
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;

/** Whether `a` came out after `b`. A finished version follows its own previews. */
function newer(a, b) {
  const [left, right] = [a, b].map((version) => {
    const [number, ...preview] = version.split("-");
    return { number, preview: preview.join("-") };
  });
  const order = (x, y) => x.localeCompare(y, "en", { numeric: true });
  const numbers = order(left.number, right.number);
  if (numbers) return numbers > 0;
  if (!left.preview || !right.preview) return !left.preview && Boolean(right.preview);
  return order(left.preview, right.preview) > 0;
}

/**
 * Looks up the newest version, at most once a day unless `now` is set.
 * `memory` keeps the last answer: { get(key), put(key, value) }.
 */
function releaseCheck({ version, memory, url = RELEASE, clock = Date.now }) {
  return async function check(now = false) {
    let { latest, at } = JSON.parse(memory.get("release") || "{}");
    if (now || !latest || clock() - at > DAY) {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      const answer = response?.ok ? await response.json().catch(() => null) : null;
      if (!VERSION.test(answer?.version))
        throw Error("Grotto could not be reached. Check your connection and try again.");
      latest = answer.version;
      memory.put("release", JSON.stringify({ latest, at: clock() }));
    }
    return { latest, available: newer(latest, version) };
  };
}

module.exports = { newer, releaseCheck };
