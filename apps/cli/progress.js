import { maxEvents, maxPreview } from '../../packages/acp/progress.js';

// Publish a rolling snapshot so a dropped request never leaves a gap in the
// next preview. Keep at most one request in flight, independent of receipts.
export function progressReporter(send) {
  const events = [];
  let seq = 0, text = '', dirty = false, sending = false, timer;

  function flush() {
    if (!dirty || sending) return;
    dirty = false;
    sending = true;
    const preview = [...text.toWellFormed()].slice(-maxPreview).join('');
    send({ seq: ++seq, preview, events: events.slice() })
      .catch(() => {})
      .finally(() => { sending = false; });
  }

  function add(event) {
    const at = new Date().toISOString();
    if (event.type === 'message') {
      text = (text + event.text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')).slice(-2 * maxPreview);
      if (events.at(-1)?.type === 'message') events.pop();
      events.push({ type: 'message', at });
    } else {
      events.push({ ...event, at });
    }
    if (events.length > maxEvents) events.shift();
    dirty = true;
    if (!timer) {
      queueMicrotask(flush);
      timer = setInterval(flush, 500);
    }
  }

  return { add, stop: () => clearInterval(timer) };
}
