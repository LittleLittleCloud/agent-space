import { afterEach, describe, expect, it } from "vitest";

import { sniff } from "../src/platform/blobs";
import type { SpaceType } from "../src/platform/space-type";
import { spaceTypes } from "../src/spaces/registry";
import { BASE, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n") as Uint8Array<ArrayBuffer>;

const upload = (user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer>) =>
  request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: user.cookie, origin: BASE, "content-type": "application/pdf" }, body: bytes });

describe("document blobs", () => {
  const feeding = spaceTypes.get("feeding") as SpaceType & { blobs: { kinds: readonly string[] } };
  const kinds = feeding.blobs;
  afterEach(() => {
    feeding.blobs = kinds;
  });

  it("recognizes PDFs by their bytes", () => {
    expect(sniff(PDF)).toEqual({ kind: "document", mime: "application/pdf" });
    expect(sniff(new TextEncoder().encode("not a pdf, just text"))).toBeNull();
  });

  it("stores a PDF as is for types that accept documents, and refuses it elsewhere", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await upload(mom, spaceId, PDF)).status).toBe(415);

    feeding.blobs = { kinds: ["image", "document"] } as SpaceType["blobs"] & { kinds: readonly string[] };
    const res = await upload(mom, spaceId, PDF);
    expect(res.status, await res.clone().text()).toBe(201);
    const view = await res.json<{ blobId: string; kind: string; mime: string; urls: Record<string, string> }>();
    expect(view).toMatchObject({ kind: "document", mime: "application/pdf" });
    expect(Object.keys(view.urls)).toEqual(["orig"]);
    const file = await request(view.urls.orig!, { headers: { cookie: mom.cookie } });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
  });
});
