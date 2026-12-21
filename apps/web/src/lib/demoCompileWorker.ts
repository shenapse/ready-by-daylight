import { type BalancingFileMap, type CompileResult, compileRuleset } from '@rbd/core';

interface CompileWorkerRequest {
  id: number;
  files: BalancingFileMap;
}

type CompileWorkerResponse =
  | { id: number; result: CompileResult }
  | { id: number; error: string };

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<CompileWorkerRequest>) => void) | null;
  postMessage: (message: CompileWorkerResponse) => void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

workerScope.onmessage = (event) => {
  const { id, files } = event.data;
  try {
    const result = compileRuleset(files);
    workerScope.postMessage({ id, result });
  } catch (error) {
    workerScope.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
