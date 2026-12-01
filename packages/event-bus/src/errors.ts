/**
 * BullMQ/ioredis emiten `error` en sus EventEmitters. Un EventEmitter de Node
 * sin listener de `error` lanza la excepción y tumba el proceso entero: un
 * blip de Redis reiniciaría los servicios en lugar de degradar y reintentar.
 *
 * Este helper centraliza el listener para todos los `Queue`/`Worker` y cuenta
 * los errores para exponerlos como `events_bus_errors_total`.
 */

export interface ErrorEmitter {
  on(event: "error", listener: (error: unknown) => void): unknown;
}

export interface BusErrorLogger {
  error: (obj: unknown, message?: string) => void;
}

export interface AttachBusErrorHandlerOptions {
  logger: BusErrorLogger;
  /** Identifica la cola/worker en el log (p. ej. `events-svc-ordenes`). */
  label: string;
  /** Hook opcional para observabilidad adicional. */
  onError?: (error: unknown) => void;
}

let busErrors = 0;

/** Errores emitidos por las conexiones/colas de BullMQ desde el arranque. */
export function getBusErrorCount(): number {
  return busErrors;
}

/**
 * Suscribe un listener de `error` que loguea y cuenta en lugar de dejar que la
 * excepción llegue a `uncaughtException`.
 */
export function attachBusErrorHandler(
  emitter: ErrorEmitter,
  options: AttachBusErrorHandlerOptions
): void {
  emitter.on("error", (error: unknown) => {
    busErrors += 1;
    options.logger.error({ err: error, emitter: options.label }, "event bus connection error");
    options.onError?.(error);
  });
}
