// El código de servicio valida el entorno al importarse. Estas suites no se
// conectan al DATABASE_URL de la app (usan Testcontainers), pero necesitan un
// valor válido para que el módulo `config` se evalúe.
process.env.NODE_ENV ??= "test";
process.env.DATABASE_URL ??= "postgres://user:pass@127.0.0.1:5432/integration";
process.env.REDIS_HOST ??= "127.0.0.1";
