import {
  ClockifyAddonClient,
  resolveClockifyPublicOrigin,
  resolveClockifyApiBaseUrl,
} from "../src";
import { describe, expect, it } from "vitest";
import { isCanonicalLoopbackHostname, isHttpsOrLoopbackHttp } from "../src/shared/loopback";

describe("isCanonicalLoopbackHostname", () => {
  it("recognizes localhost and IPv4 loopback", () => {
    expect(isCanonicalLoopbackHostname("localhost")).toBe(true);
    expect(isCanonicalLoopbackHostname("127.0.0.1")).toBe(true);
  });

  it("recognizes IPv6 loopback whether or not the caller kept the brackets", () => {
    expect(isCanonicalLoopbackHostname("[::1]")).toBe(true);
    expect(isCanonicalLoopbackHostname("::1")).toBe(true);
  });

  it("rejects non-canonical loopback spellings", () => {
    expect(isCanonicalLoopbackHostname("127.1")).toBe(false);
    expect(isCanonicalLoopbackHostname("0x7f000001")).toBe(false);
    expect(isCanonicalLoopbackHostname("2130706433")).toBe(false);
    expect(isCanonicalLoopbackHostname("LOCALHOST")).toBe(false);
  });
});

describe("isHttpsOrLoopbackHttp", () => {
  it("accepts HTTPS for any host", () => {
    expect(isHttpsOrLoopbackHttp(new URL("https://api.example/api"))).toBe(true);
  });

  it("accepts HTTP only on canonical loopback, bracketed or not", () => {
    expect(isHttpsOrLoopbackHttp(new URL("http://[::1]:8080/api"))).toBe(true);
    expect(isHttpsOrLoopbackHttp(new URL("http://127.0.0.1:8080/api"))).toBe(true);
    expect(isHttpsOrLoopbackHttp(new URL("http://api.example/api"))).toBe(false);
  });
});

it("applies the raw canonical host policy consistently to local origins and API bases", () => {
  for (const host of [
    "127.1",
    "0177.0.0.1",
    "0x7f000001",
    "2130706433",
    "LOCALHOST",
    "[0:0:0:0:0:0:0:1]",
    "user@localhost",
  ]) {
    const requestUrl = "http://" + host + "/base";
    expect(() =>
      resolveClockifyPublicOrigin({ requestUrl, allowLocalRequestOrigin: true }),
    ).toThrow();
    expect(resolveClockifyApiBaseUrl({ apiUrl: requestUrl })).toBeUndefined();
    expect(() => new ClockifyAddonClient({ backendUrl: requestUrl, token: "test" })).toThrow();
  }
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const requestUrl = "http://" + host + ":8080/base";
    expect(resolveClockifyPublicOrigin({ requestUrl, allowLocalRequestOrigin: true })).toBe(
      new URL(requestUrl).origin,
    );
    expect(resolveClockifyApiBaseUrl({ apiUrl: requestUrl })).toBe(requestUrl + "/v1");
  }
});
