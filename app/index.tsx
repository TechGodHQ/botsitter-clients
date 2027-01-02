import React from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import GatewaySettingsScreen from "../src/components/GatewaySettingsScreen";
import SidebarScreen from "../src/components/SidebarScreen";
import { buildTimeGatewayUrl, loadStoredGatewayUrl, setGatewayUrlOverride } from "../src/lib/gateway";

/**
 * Client root. Web uses the same-origin gateway and goes straight to the
 * sidebar; native asks for the gateway address first, then shows the sidebar.
 * Nothing here reads or stores a service key.
 */
export default function Index() {
  const native = Platform.OS !== "web";
  const [ready, setReady] = React.useState(!native);
  const [gatewayUrl, setGatewayUrl] = React.useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);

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
          setGatewayUrl(url);
          setSettingsOpen(false);
        }}
        onCancel={gatewayUrl ? () => setSettingsOpen(false) : undefined}
      />
    );
  }

  return <SidebarScreen onOpenSettings={native ? () => setSettingsOpen(true) : undefined} />;
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f172a",
  },
});
