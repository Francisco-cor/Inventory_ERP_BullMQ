# ADR 012 — Autenticación de lecturas, sesión de dashboard y TLS de borde

- **Estado:** Aceptado
- **Fecha:** 2026-11-13
- **Contexto previo:** ADR 005 (seguridad por capas)

## Contexto

Hasta este incremento, las escrituras exigían `X-Api-Key`, pero los `GET`, el
stream SSE y el dashboard estaban abiertos. Además, cualquier API key válida se
trataba como `admin` de forma implícita (`requireRole` hacía bypass si
`apiKeyValid`), no había rotación y nginx solo escuchaba HTTP. El dashboard era
un SPA estático que llamaba a la API sin credenciales y se publicaba
directamente en el puerto 3000.

## Decisión

1. **Sesión httpOnly para el dashboard.** Un servicio pequeño, `svc-auth`,
   valida credenciales contra `AUTH_USERS` (hashes `scrypt`) y emite un JWT de
   sesión en la cookie `erp_session` (`HttpOnly`, `SameSite=Strict`, `Secure` en
   producción). Los servicios validan la cookie con el mismo `JWT_SECRET`.
2. **CSRF de doble submit.** `svc-auth` emite además `erp_csrf` (legible por el
   SPA). Toda mutación autenticada por cookie exige `X-CSRF-Token` con el mismo
   valor; sin él responde 403.
3. **API keys con `kid` y scopes.** `API_KEYS` es un array JSON de
   `{kid, key, scopes, role?}`. El rol se deriva de los scopes si no se indica;
   `ADMIN_API_KEY` queda como clave legacy con todos los scopes. Se pueden
   mantener dos claves activas para rotar sin cortar clientes. Ya no existe el
   admin implícito: un key `read` recibe 403 en `/admin/*`.
4. **Lecturas autenticadas.** `GET` de productos, stock, órdenes, alertas,
   eventos y SLA, y el stream SSE, pasan por `requireAuth`. Roles `lector`,
   `operador` y `admin` pueden leer.
5. **TLS en el borde.** nginx escucha 443 (TLS 1.2/1.3), envía HSTS, redirige
   80→443 y mantiene `/health*` en 80 para probes. El Compose local genera una
   CA y un certificado autofirmado con el servicio `certgen`; producción debe
   montar certificados reales o usar un terminador externo.
6. **Un solo origen.** nginx sirve el dashboard en `/` y la API en `/api/*`, así
   que cookies `SameSite=Strict` y CSRF funcionan sin CORS. El puerto 3000 del
   dashboard deja de publicarse en el host en el stack base.

## Consecuencias

- El login requiere `JWT_SECRET` (mín. 32 caracteres) y al menos un usuario en
  `AUTH_USERS`. Sin usuarios, `svc-auth` arranca pero el login responde 503.
- `JWT_SECRET` es obligatorio en producción: sin él los servicios fallan
  cerrados al arrancar.
- Los clientes M2M que usaban `ADMIN_API_KEY` siguen funcionando; los que
  necesiten menor privilegio deben migrar a `API_KEYS` con scopes.
- Los tests y scripts pasan a `https://localhost`; la CA local se exporta con
  `scripts/export-dev-ca.sh` para verificar TLS de verdad.
- El rate limit de login es 5 intentos/minuto por IP en `svc-auth` (además del
  scrypt y del límite de nginx para `/api/v1/auth/`).

## Alternativas descartadas

- **JWT bearer en memoria en el SPA:** expone el token a JavaScript y complica
  SSE; no resuelve el requisito de cookie httpOnly.
- **BFF que inyecta la API key:** añade un runtime y un proxy extra; la cookie
  de sesión validada por cada servicio es más simple y mantiene el aislamiento.
- **`auth_request` de nginx contra svc-auth:** una subrequest por cada lectura y
  por SSE, y no aporta frente a validar el JWT en el servicio.
- **TLS interno de Postgres/Redis en el mismo cambio:** obliga a tocar todas las
  conexiones de `pg`, `ioredis` y BullMQ y a generar certificados por host;
  queda como fase separada.
