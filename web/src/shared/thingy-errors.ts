function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

// A request that never reached the server rejects with the browser's own
// words ("Failed to fetch", "Load failed"), which every surface then showed
// to the reader. The original stays on `cause`.
function unreachableError(cause: unknown): Error {
  const error = new Error("Thingy couldn't be reached. Check your connection and try again.");
  error.cause = cause;
  return error;
}

export { errorMessage, unreachableError };
