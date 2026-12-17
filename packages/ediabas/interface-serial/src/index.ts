export { SerialTimeoutError } from "./errors.js";
export { MockSerialTransport } from "./mockSerialTransport.js";
export { WebSerialTransport, type WebSerialPortLike } from "./webSerialTransport.js";
export { SerialInterface } from "./SerialInterface.js";
export * from "./kdcan/index.js";
export * from "./ads/index.js";
export {
  SerialCommParameterIds,
  SerialInitModes,
  SerialProtocols
} from "./types.js";
export type {
  SerialCommParameterId,
  SerialCommParameterState,
  SerialDataBits,
  SerialInitMode,
  SerialInterfaceConfig,
  SerialParity,
  SerialProtocol,
  SerialStopBits,
  SerialTransport,
  SerialTransportConfig
} from "./types.js";

// `NodeSerialTransport` lives behind `@emdzej/probe-ediabas-interface-serial/node`
// so the default browser bundle doesn't try to resolve `serialport` (a
// Node-only native dep). Importing from the main entry is browser-safe.
