// Send only the existing mobile view, never raw Codex events.
export function subscribe(res, id, read) {
  let pending, running = false, closed = false, next = false, prior;
  let due = Infinity;
  function schedule(delay = 240) {
    if (closed) return;
    if (running) { next = true; return; }
    if (pending && due <= Date.now() + delay) return;
    clearTimeout(pending);
    due = Date.now() + delay;
    pending = setTimeout(update, delay);
  }
  async function update() {
    pending = null;
    if (closed || res.destroyed) return;
    if (res.writableNeedDrain) return schedule(500);
    running = true;
    let delay = 2500;
    try {
      const view = await read(id);
      if (closed || res.destroyed) return;
      const data = JSON.stringify(view);
      if (data !== prior) {
        res.write("event: view\ndata: " + data + "\n\n");
        prior = data;
      }
      delay = view.busy ? (view.desktop ? 850 : 1800) : 5000;
    } catch {
      if (!closed && !res.destroyed) res.write("event: retryread\ndata: 1\n\n");
    } finally {
      running = false;
      schedule(next ? 240 : delay);
      next = false;
    }
  }
  res.on("close", () => { closed = true; clearTimeout(pending); });
  schedule(0);
  return schedule;
}
