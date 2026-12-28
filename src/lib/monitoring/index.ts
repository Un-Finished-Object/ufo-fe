export { monitoring } from "./faroClient";
export {
  classifyInAppBrowser,
  detectOsName,
  getCurrentRoutePattern,
  getEnvironmentAttributes,
  getMonitoringAppEnv,
  getMonitoringAppVersion,
  getNetworkEffectiveType,
  getViewportBucket,
  resolveMonitoringMode,
  setCurrentRoutePattern,
} from "./context";
export {
  normalizeApiEndpointPattern,
  normalizeRoutePattern,
  sanitizeMonitoringText,
  sanitizeUrlForMonitoring,
} from "./sanitize";
export {
  attemptChunkLoadRecovery,
  canAttemptChunkLoadRecovery,
  CHUNK_RECOVERY_STORAGE_KEY,
  isChunkLoadError,
} from "./chunkRecovery";
export {
  flushImageResourceSummary,
  startImageResourceObserver,
} from "./imageResourceObserver";
export {
  consumeStompIntentionalClose,
  isStompIntentionalClose,
  markStompConnectStart,
  markStompConnectSuccess,
  recordStompDisconnected,
  recordStompErrorFrame,
  recordStompMessageEcho,
  recordStompMessageEchoTimeout,
  recordStompMessagePublishFailed,
  resetStompMetrics,
  setStompIntentionalClose,
  trackStompMessageSent,
} from "./stompMetrics";
export type {
  AuthLifecycleAnomalyEvent,
  ChunkRecoverySource,
  ClientEnvironmentAttributes,
  HttpAnomalyEvent,
  InAppBrowserType,
  MonitoringFacade,
  MonitoringMode,
  NetworkEffectiveType,
  OsName,
  StompConnectKind,
  ViewportBucket,
} from "./types";
