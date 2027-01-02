/**
 * Unit tests for the gateway connection module.
 *
 * Covers endpoint policy, same-origin web base, native gateway base
 * construction, build-time config precedence, the device-stored URL override
 * and the service segment. No key is ever part of this module.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  apiBaseUrl,
  buildTimeGatewayUrl,
  clearStoredGatewayUrl,
  configuredGatewayUrl,
  gatewayApiBase,
  GATEWAY_STORAGE_KEY,
  loadStoredGatewayUrl,
  serviceApiBaseUrl,
  setGatewayUrlOverride,
  storeGatewayUrl,
  validateEndpoint,
  webApiBase,
} from "../../src/lib/gateway";

afterEach(async () => {
  setGatewayUrlOverride(null);
  await AsyncStorage.clear();
  delete process.env.EXPO_PUBLIC_GATEWAY_URL;
  delete (globalThis as Record<string, unknown>).location;
});

describe("validateEndpoint", () => {
  it("accepts https URL", () => {
    expect(validateEndpoint("https://botsitter.example.invalid")).toBe(
      "https://botsitter.example.invalid"
    );
  });

  it("accepts https URL with path", () => {
    expect(validateEndpoint("https://botsitter.example.invalid/api")).toBe(
      "https://botsitter.example.invalid/api"
    );
  });

  it("strips trailing slash from https URL", () => {
    expect(validateEndpoint("https://botsitter.example.invalid/")).toBe(
      "https://botsitter.example.invalid"
    );
  });

  it("accepts http://localhost", () => {
    expect(validateEndpoint("http://localhost:8080")).toBe("http://localhost:8080");
  });

  it("accepts http://127.0.0.1", () => {
    expect(validateEndpoint("http://127.0.0.1:9999")).toBe("http://127.0.0.1:9999");
  });

  it("accepts Tailscale CGNAT IP 100.64.x.x", () => {
    expect(validateEndpoint("http://100.64.1.50:8080")).toBe("http://100.64.1.50:8080");
  });

  it("accepts Tailscale MagicDNS host", () => {
    expect(validateEndpoint("http://botsitter.tailnet.ts.net")).toBe(
      "http://botsitter.tailnet.ts.net"
    );
  });

  it("rejects plain http to an arbitrary host", () => {
    expect(() => validateEndpoint("http://botsitter.example.invalid")).toThrow(/HTTP is only allowed/);
  });

  it("rejects credentials in the URL", () => {
    expect(() => validateEndpoint("https://user:pass@botsitter.example.invalid")).toThrow(
      /must not include credentials/
    );
  });

  it("rejects query strings and fragments", () => {
    expect(() => validateEndpoint("https://botsitter.example.invalid?key=x")).toThrow(
      /must not include a query string/
    );
    expect(() => validateEndpoint("https://botsitter.example.invalid#x")).toThrow(
      /must not include a fragment/
    );
  });

  it("rejects non-http schemes", () => {
    expect(() => validateEndpoint("ftp://botsitter.example.invalid")).toThrow(/https/);
  });
});

describe("API bases", () => {
  it("webApiBase uses the page origin plus /api", () => {
    (globalThis as Record<string, unknown>).location = { origin: "https://clients.example.invalid" };
    expect(webApiBase()).toBe("https://clients.example.invalid/api");
  });

  it("gatewayApiBase appends /api to a configured gateway", () => {
    expect(gatewayApiBase("https://botsitter.example.invalid")).toBe(
      "https://botsitter.example.invalid/api"
    );
  });

  it("serviceApiBaseUrl appends the service segment", () => {
    setGatewayUrlOverride("https://botsitter.example.invalid");
    expect(serviceApiBaseUrl("botsitter")).toBe(
      "https://botsitter.example.invalid/api/botsitter"
    );
  });

  it("apiBaseUrl throws on native without a configured gateway", () => {
    // The jest environment is native (react-native platform), so there is no
    // device or build-time gateway here.
    expect(configuredGatewayUrl()).toBeNull();
    expect(() => apiBaseUrl()).toThrow(/not configured/);
  });
});

describe("build-time configuration", () => {
  it("uses EXPO_PUBLIC_GATEWAY_URL when valid", () => {
    process.env.EXPO_PUBLIC_GATEWAY_URL = "https://env.example.invalid";
    expect(buildTimeGatewayUrl()).toBe("https://env.example.invalid");
  });

  it("ignores an invalid build-time URL", () => {
    process.env.EXPO_PUBLIC_GATEWAY_URL = "http://not-tailnet.example.invalid";
    expect(buildTimeGatewayUrl()).toBeNull();
  });
});

describe("device-stored override", () => {
  it("stores, loads and clears the native gateway URL", async () => {
    const stored = await storeGatewayUrl("https://botsitter.example.invalid/");
    expect(stored).toBe("https://botsitter.example.invalid");
    expect(await loadStoredGatewayUrl()).toBe("https://botsitter.example.invalid");
    expect(configuredGatewayUrl()).toBe("https://botsitter.example.invalid");

    await clearStoredGatewayUrl();
    expect(await loadStoredGatewayUrl()).toBeNull();
    expect(configuredGatewayUrl()).toBeNull();
  });

  it("never persists a value under a key-looking storage name", async () => {
    await storeGatewayUrl("https://botsitter.example.invalid");
    const keys = await AsyncStorage.getAllKeys();
    expect(keys).toEqual([GATEWAY_STORAGE_KEY]);
    const raw = await AsyncStorage.getItem(GATEWAY_STORAGE_KEY);
    expect(raw).not.toMatch(/token|key/i);
  });
});
