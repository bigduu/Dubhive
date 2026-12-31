// Only a queued assignment may submit. Once we know an execution ID,
// a missing snapshot is never permission to create a replacement.
async function syncAssignment(store, host, assignment) {
  const { id, generation, status, request } = assignment;
  const key = { principal: request.principal, assignmentId: id };
  const snapshot = status === 'queued' ? await host.submit(request) : await host.inspect(key);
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
export async function reconcile(store, host, onError) {
  let pending = false;
  for (const assignment of store.pending()) {
    try {
      if (await syncAssignment(store, host, assignment)) pending = true;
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

  let active;
  let stopped = false;
  let requested = false;

  async function tick() {
    requested = false;
    let pending = true;
    const next = new Map();
    try {
      pending = await reconcile(store, host, (error, id) => {
        next.set(id, error.notice ?? '暂时无法核对执行回执，将保留原派工并继续查询。');
        if (!warnings.has(id)) console.error('执行核对失败', id, error.message);
      });
      warnings.clear();
      for (const [id, notice] of next) warnings.set(id, notice);
    } catch (error) {
      console.error('读取待处理派工失败', error.message);
    }
    active = undefined;
    if (!stopped && (pending || requested)) {
      retryMs = warnings.size ? Math.min(retryMs * 2, 5000) : intervalMs;
      schedule(requested ? 0 : retryMs);
    }
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { active = tick(); }, ms);
  }

  return {
    warnings,
    wake() {
      if (stopped) return;
      if (active) requested = true;
      else schedule(0);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await active;
    },
  };
}
