// Only a queued assignment may submit. Once we know an execution ID,
// a missing snapshot is never permission to create a replacement.
function syncAssignment(store, host, assignment) {
  const { id, generation, status, request } = assignment;
  const key = { principal: request.principal, assignmentId: id };
  const snapshot = status === 'queued' ? host.submit(request) : host.inspect(key);
  if (!snapshot || snapshot.assignmentId !== id || snapshot.generation !== generation ||
      !['running', 'completed'].includes(snapshot.status) ||
      (status === 'running' && snapshot.executionId !== assignment.executionId)) {
    throw new Error('无法核对执行记录，保留原派工');
  }
  const binding = { assignmentId: id, executionId: snapshot.executionId };
  if (status === 'queued') store.start(binding);
  if (snapshot.status === 'completed') {
    store.submit({ ...binding, result: snapshot.result });
  }
  return snapshot.status === 'running';
}

// Continue reconciling other tickets even if one reply is unavailable.
export function reconcile(store, host, onError) {
  let pending = false;
  for (const assignment of store.pending()) {
    try {
      if (syncAssignment(store, host, assignment)) pending = true;
    } catch (error) {
      onError(error, assignment.id);
      pending = true;
    }
  }
  return pending;
}

export function createDispatcher(store, host, intervalMs = 500) {
  let timer;
  let retryMs = intervalMs;
  const warnings = new Map();

  function tick() {
    timer = undefined;
    const previous = new Map(warnings);
    warnings.clear();
    let pending = true;
    try {
      pending = reconcile(store, host, (error, id) => {
        warnings.set(id, '尚未取得有效执行回执，已保留原派工，将自动重试。');
        if (!previous.has(id)) console.error('执行核对失败', id, error.message);
      });
    } catch (error) {
      console.error('读取待处理派工失败', error.message);
    }
    if (pending) {
      const delayed = warnings.size > 0;
      retryMs = delayed ? Math.min(retryMs * 2, 5000) : intervalMs;
      timer = setTimeout(tick, retryMs);
    }
  }

  return {
    wake() {
      clearTimeout(timer);
      timer = setTimeout(tick, 0);
    },
    warnings,
    stop() { clearTimeout(timer); },
  };
}
