// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, VertoriaApi } from "./api.js";

const token = "media-test-token";

function client() {
  document.head.innerHTML = `<meta name="vertoria-token" content="${token}">`;
  sessionStorage.clear();
  return new VertoriaApi();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  sessionStorage.clear();
});

describe("authenticated media API client", () => {
  it("loads asset preview bytes with the local token and validates image MIME", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const fetchMock = vi.fn(async () => new Response(bytes, { status: 200, headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetchMock);
    const api = client();
    await api.initialize();

    const blob = await api.getAssetPreviewBlob("session/one", "CHAR SAMPLE");
    expect(blob.type).toBe("image/png");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/projects/session%2Fone/assets/CHAR%20SAMPLE/preview",
      { headers: { "X-Vertoria-Token": token } },
    );
  });

  it("loads voice audio bytes with the local token and validates audio MIME", async () => {
    const bytes = new Uint8Array([82, 73, 70, 70]);
    const fetchMock = vi.fn(async () => new Response(bytes, { status: 200, headers: { "content-type": "audio/wav" } }));
    vi.stubGlobal("fetch", fetchMock);
    const api = client();
    await api.initialize();

    const blob = await api.getVoiceAudioBlob("session-1", "VOICE_GAL_HUM");
    expect(blob.type).toBe("audio/wav");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/projects/session-1/voices/VOICE_GAL_HUM/audio",
      { headers: { "X-Vertoria-Token": token } },
    );
  });

  it("surfaces authenticated endpoint errors and rejects successful JSON in place of media", async () => {
    const unauthorizedFetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: "INVALID_LOCAL_TOKEN", message: "A valid local session token is required" } }), { status: 401, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", unauthorizedFetch);
    const unauthorizedApi = client();
    await unauthorizedApi.initialize();
    await expect(unauthorizedApi.getAssetPreviewBlob("session-1", "CHAR_MAIN")).rejects.toMatchObject({ code: "INVALID_LOCAL_TOKEN", status: 401 });

    const jsonFetch = vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json; charset=utf-8" } }));
    vi.stubGlobal("fetch", jsonFetch);
    const jsonApi = client();
    await jsonApi.initialize();
    await expect(jsonApi.getVoiceAudioBlob("session-1", "VOICE_MAIN")).rejects.toBeInstanceOf(ApiError);
    await expect(jsonApi.getVoiceAudioBlob("session-1", "VOICE_MAIN")).rejects.toMatchObject({ code: "INVALID_MEDIA_RESPONSE" });
  });
});
