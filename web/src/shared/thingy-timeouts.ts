// @ts-check
const DEFAULT_API_TIMEOUT_MS = 60000;
const AGENT_RESPONSE_TIMEOUT_MS = 190000;
const AGENT_SETUP_TIMEOUT_MS = 45000;
// Max quiet gap between SSE chunks once a stream has started. The server's
// one promise during a long silence is its "Still digging" status, 75 seconds
// into the answer, so this must be well past that or the two race. CloudFront
// drops an origin that is silent for 120 seconds, so it is short of that.
const STREAM_IDLE_TIMEOUT_MS = 110000;

export { AGENT_RESPONSE_TIMEOUT_MS, AGENT_SETUP_TIMEOUT_MS, DEFAULT_API_TIMEOUT_MS, STREAM_IDLE_TIMEOUT_MS };
