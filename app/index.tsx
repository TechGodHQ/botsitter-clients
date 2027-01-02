import React from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import GatewaySettingsScreen from "../src/components/GatewaySettingsScreen";
import { openSseStream } from "../src/lib/event-stream";
import {
  BOTSITTER_SERVICE,
  buildTimeGatewayUrl,
  loadStoredGatewayUrl,
  serviceApiBaseUrl,
  setGatewayUrlOverride,
} from "../src/lib/gateway";

interface ServiceEcho {
  ok?: boolean;
  method?: string;
  path?: string;
  login?: string | null;
  keyPresent?: boolean;
}

type Probe =
  | { state: "checking" }
  | { state: "ok"; echo: ServiceEcho }
  | { state: "error"; message: string };

/**
 * Placeholder screen. It answers one question: do the gateway and the service
 * behind it answer? The gateway holds the service key; this screen never sees
 * it. Web calls the same origin; native asks for a gateway address first.
 */
export default function Index() {
  const native = Platform.OS !== "web";
  const [ready, setReady] = React.useState(!native);
  const [gatewayUrl, setGatewayUrl] = React.useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [probe, setProbe] = React.useState<Probe>({ state: "checking" });
  const [streamCount, setStreamCount] = React.useState<number | null>(null);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!native) return;
    let cancelled = false;
    (async () => {
      const stored = await loadStoredGatewayUrl().catch(() => null);
      const initial = stored ?? buildTimeGatewayUrl();
      setGatewayUrlOverride(initial);
      if (!cancelled) {
        setGatewayUrl(initial);
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [native]);

  const configured = !native || Boolean(gatewayUrl);

  React.useEffect(() => {
    if (!ready || !configured) return;
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const base = serviceApiBaseUrl(BOTSITTER_SERVICE);
        const response = await fetch(base, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Gateway answered HTTP ${response.status}`);
        }
        const echo = (await response.json()) as ServiceEcho;
        if (!cancelled) setProbe({ state: "ok", echo });
      } catch (e) {
        if (!cancelled) {
          setProbe({ state: "error", message: (e as Error).message });
        }
      }
    })();

    // The stand-in upstream carries one short event stream; a count proves the
    // gateway does not buffer it. A real service may not expose this yet.
    let events = 0;
    openSseStream({
      url: `${serviceApiBaseUrl(BOTSITTER_SERVICE)}/events`,
      signal: controller.signal,
      onEvent: () => {
        events += 1;
        if (!cancelled) setStreamCount(events);
      },
    }).catch(() => {
      if (!cancelled && events === 0) setStreamCount(null);
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [ready, configured, gatewayUrl, attempt]);

  if (!ready) {
    return (
      <View style={styles.center} testID="gateway-boot">
        <ActivityIndicator size="large" color="#6366f1" />
      </View>
    );
  }

  if (native && (!gatewayUrl || settingsOpen)) {
    return (
      <GatewaySettingsScreen
        initialUrl={gatewayUrl}
        onSaved={(url) => {
          setProbe({ state: "checking" });
          setStreamCount(null);
          setGatewayUrl(url);
          setSettingsOpen(false);
        }}
        onCancel={gatewayUrl ? () => setSettingsOpen(false) : undefined}
      />
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="placeholder-screen">
      <Text style={styles.title} accessibilityRole="header">
        BotSitter Clients
      </Text>
      <Text style={styles.subtitle}>Placeholder — checks that the gateway and its service answer.</Text>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Gateway</Text>
        <Text style={styles.cardValue} testID="gateway-target">
          {native ? gatewayUrl : "same origin"}
        </Text>

        <Text style={styles.cardLabel}>Service</Text>
        <Text style={styles.cardValue} testID="probe-status">
          {probe.state === "checking" ? "checking…" : probe.state === "ok" ? "ok" : "error"}
        </Text>

        {probe.state === "ok" ? (
          <View testID="probe-detail">
            <Text style={styles.detail} testID="probe-path">
              path: {probe.echo.path ?? "unknown"}
            </Text>
            <Text style={styles.detail} testID="probe-login">
              login: {probe.echo.login ?? "none"}
            </Text>
            <Text style={styles.detail} testID="probe-key">
              key present upstream: {probe.echo.keyPresent ? "yes" : "no"}
            </Text>
          </View>
        ) : null}

        {probe.state === "error" ? (
          <Text style={styles.error} testID="gateway-error" accessibilityRole="alert">
            {probe.message}
          </Text>
        ) : null}

        <Text style={styles.cardLabel}>Event stream</Text>
        <Text style={styles.detail} testID="stream-count">
          {streamCount === null ? "no events" : `${streamCount} event${streamCount === 1 ? "" : "s"} received`}
        </Text>

        <Pressable
          style={styles.button}
          onPress={() => {
            setProbe({ state: "checking" });
            setStreamCount(null);
            setAttempt((value) => value + 1);
          }}
          testID="retry-button"
          accessibilityRole="button"
          accessibilityLabel="Check again"
        >
          <Text style={styles.buttonText}>Check again</Text>
        </Pressable>

        {native ? (
          <Pressable
            style={styles.secondaryButton}
            onPress={() => setSettingsOpen(true)}
            testID="settings-button"
            accessibilityRole="button"
            accessibilityLabel="Gateway settings"
          >
            <Text style={styles.secondaryText}>Gateway settings</Text>
          </Pressable>
        ) : null}
      </View>

      <Text style={styles.note}>
        Clients own nothing: this screen reads only what the pre-gated fixture or service returns.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#0f172a",
  },
  content: {
    padding: 24,
    gap: 12,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f172a",
  },
  title: {
    fontSize: 30,
    fontWeight: "700",
    color: "#f8fafc",
  },
  subtitle: {
    fontSize: 14,
    color: "#94a3b8",
    marginBottom: 8,
  },
  card: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 20,
    gap: 6,
  },
  cardLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#94a3b8",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 8,
  },
  cardValue: {
    fontSize: 16,
    color: "#f8fafc",
  },
  detail: {
    fontSize: 14,
    color: "#cbd5e1",
  },
  error: {
    fontSize: 14,
    color: "#f87171",
  },
  button: {
    backgroundColor: "#6366f1",
    borderRadius: 8,
    padding: 14,
    alignItems: "center",
    marginTop: 16,
  },
  buttonText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 15,
  },
  secondaryButton: {
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
    marginTop: 8,
    borderWidth: 1,
    borderColor: "#475569",
  },
  secondaryText: {
    color: "#94a3b8",
    fontSize: 14,
  },
  note: {
    fontSize: 12,
    color: "#475569",
    marginTop: 8,
  },
});
