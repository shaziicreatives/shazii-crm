import { createHmac, timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/neon/admin-client";

export const NEON_MEDIA_BUCKETS = ["avatars", "flow-media", "chat-media", "crm-uploads"] as const;
export type NeonMediaBucket = (typeof NEON_MEDIA_BUCKETS)[number];

const PUBLIC_BUCKETS = new Set<string>(["flow-media", "chat-media"]);

function mediaSecret(): string {
  const secret = process.env.MEDIA_URL_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("MEDIA_URL_SECRET must be configured with at least 32 characters.");
  }
  return secret;
}

function signatureFor(bucket: string, path: string): string {
  return createHmac("sha256", mediaSecret()).update(`${bucket}\n${path}`).digest("hex");
}

export function isPublicMediaBucket(bucket: string): boolean {
  return PUBLIC_BUCKETS.has(bucket);
}

export function createMediaPublicUrl(bucket: string, path: string): string {
  const base = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";
  const url = new URL("/api/storage/objects", base);
  url.searchParams.set("bucket", bucket);
  url.searchParams.set("path", path);
  if (isPublicMediaBucket(bucket)) url.searchParams.set("sig", signatureFor(bucket, path));
  return url.toString();
}

export function verifyMediaSignature(bucket: string, path: string, supplied: string): boolean {
  try {
    const expected = Buffer.from(signatureFor(bucket, path), "hex");
    const actual = Buffer.from(supplied, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function accountIdFromPath(path: string): string | null {
  const match = path.match(/^account-([0-9a-f-]{36})\//i);
  return match?.[1] ?? null;
}

export const neonMediaStorage = {
  from(bucket: string) {
    if (!NEON_MEDIA_BUCKETS.includes(bucket as NeonMediaBucket)) {
      throw new Error("Unsupported media bucket.");
    }
    return {
      async upload(
        path: string,
        body: Uint8Array | Buffer,
        options: { contentType: string; cacheControl?: string; upsert?: boolean },
      ) {
        const accountId = accountIdFromPath(path);
        if (!accountId) return { error: { message: "Media path is not account-scoped." } };
        const buffer = Buffer.from(body);
        if (buffer.byteLength > 16 * 1024 * 1024) {
          return { error: { message: "Media exceeds the 16 MB limit." } };
        }
        const row = {
          account_id: accountId,
          bucket,
          object_path: path,
          content_type: options.contentType || "application/octet-stream",
          byte_size: buffer.byteLength,
          data_base64: buffer.toString("base64"),
        };
        const result = options.upsert
          ? await supabaseAdmin().from("media_objects").upsert(row, { onConflict: "bucket,object_path" })
          : await supabaseAdmin().from("media_objects").insert(row);
        return { error: result.error ? { message: result.error.message } : null };
      },
      getPublicUrl(path: string) {
        return { data: { publicUrl: createMediaPublicUrl(bucket, path) } };
      },
    };
  },
};
