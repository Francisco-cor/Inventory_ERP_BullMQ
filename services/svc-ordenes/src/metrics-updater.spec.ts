import { createMetrics, startMetricsUpdater } from "@erp/metrics";
import { describe, expect, it } from "vitest";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("startMetricsUpdater outbox getters", () => {
  it("leaves gauges unset and counts the failure when the DB scrape returns null", async () => {
    const metrics = createMetrics("metrics-failure");
    const timer = startMetricsUpdater(
      metrics,
      "svc-metrics-failure",
      {
        getOutboxPending: async () => null,
        getOutboxLag: async () => null,
        getOutboxDeliveryMetrics: async () => null,
      },
      10
    );

    try {
      await wait(60);
    } finally {
      clearInterval(timer);
    }

    const text = await metrics.registry.metrics();
    expect(text).toMatch(
      /outbox_metrics_scrape_failed_total\{[^}]*metric="outbox_pending"[^}]*\} [1-9]/
    );
    expect(text).toMatch(
      /outbox_metrics_scrape_failed_total\{[^}]*metric="outbox_lag"[^}]*\} [1-9]/
    );
    // Un fallo no debe publicar "0 mensajes pendientes".
    expect(text).not.toMatch(/outbox_pending\{[^}]*service="svc-metrics-failure"[^}]*\}/);
    expect(text).not.toMatch(/outbox_lag_seconds\{[^}]*service="svc-metrics-failure"[^}]*\}/);
  });

  it("publishes the gauge when the scrape succeeds", async () => {
    const metrics = createMetrics("metrics-success");
    const timer = startMetricsUpdater(
      metrics,
      "svc-metrics-success",
      {
        getOutboxPending: async () => 7,
        getOutboxLag: async () => 2,
      },
      10
    );

    try {
      await wait(60);
    } finally {
      clearInterval(timer);
    }

    const text = await metrics.registry.metrics();
    expect(text).toMatch(/outbox_pending\{service="svc-metrics-success"\} 7/);
    expect(text).toMatch(/outbox_lag_seconds\{service="svc-metrics-success"\} 2/);
    expect(text).not.toMatch(
      /outbox_metrics_scrape_failed_total\{[^}]*service="svc-metrics-success"/
    );
  });
});
