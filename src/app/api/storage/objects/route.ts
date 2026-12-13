import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/neon/admin-client";
import {
  createMediaPublicUrl,
  isPublicMediaBucket,
  NEON_MEDIA_BUCKETS,
  verifyMediaSignature,
} from "@/lib/neon/storage";
import { MEDIA_MAX_BYTES } from "@/lib/storage/upload-media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validPath(path: string): boolean {
  return !!path && !path.includes("\\") && !path.split("/").some((part) => part === "." || part === "..");
}

function allowedBucket(bucket: string): boolean {
  return NEON_MEDIA_BUCKETS.includes(bucket as (typeof NEON_MEDIA_BUCKETS)[number]);
}

export async function POST(request: Request) {
  try {
    const viewerContext = await requireRole("viewer");
    const form = await request.formData();
    const bucket = String(form.get("bucket") ?? "");
    const path = String(form.get("path") ?? "");
    const file = form.get("file");
    const ctx = bucket === "avatars" ? viewerContext : await requireRole("agent");

    if (!allowedBucket(bucket) || !validPath(path)) {
      return NextResponse.json({ error: "Invalid media destination." }, { status: 400 });
    }
    if (!path.startsWith(`account-${ctx.accountId}/`)) {
      return NextResponse.json({ error: "Media path is outside your account." }, { status: 403 });
    }
    if (bucket === "avatars" && !path.startsWith(`account-${ctx.accountId}/${ctx.userId}/`)) {
      return NextResponse.json({ error: "Avatar path is outside your user folder." }, { status: 403 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "A file is required." }, { status: 400 });
    }
    const maxBytes = bucket === "avatars" ? 2 * 1024 * 1024 : MEDIA_MAX_BYTES;
    if (file.size <= 0 || file.size > maxBytes) {
      return NextResponse.json({ error: "Media must be between 1 byte and 16 MB." }, { status: 413 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const result = await supabaseAdmin().from("media_objects").upsert(
      {
        account_id: ctx.accountId,
        bucket,
        object_path: path,
        content_type: file.type || "application/octet-stream",
        byte_size: bytes.byteLength,
        data_base64: bytes.toString("base64"),
      },
      { onConflict: "bucket,object_path" },
    );
    if (result.error) {
      console.error("[media-upload] Neon write failed:", result.error);
      return NextResponse.json({ error: "Media upload failed." }, { status: 500 });
    }

    return NextResponse.json({ path, publicUrl: createMediaPublicUrl(bucket, path) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const bucket = url.searchParams.get("bucket") ?? "";
  const path = url.searchParams.get("path") ?? "";
  const signature = url.searchParams.get("sig") ?? "";

  if (!allowedBucket(bucket) || !validPath(path)) {
    return new Response("Not found", { status: 404 });
  }

  if (isPublicMediaBucket(bucket)) {
    if (!verifyMediaSignature(bucket, path, signature)) {
      return new Response("Not found", { status: 404 });
    }
  } else {
    try {
      const ctx = await requireRole("viewer");
      if (!path.startsWith(`account-${ctx.accountId}/`)) {
        return new Response("Not found", { status: 404 });
      }
    } catch {
      return new Response("Unauthorized", { status: 401 });
    }
  }

  const { data, error } = await supabaseAdmin()
    .from("media_objects")
    .select("content_type, data_base64, byte_size")
    .eq("bucket", bucket)
    .eq("object_path", path)
    .maybeSingle();

  if (error || !data) return new Response("Not found", { status: 404 });

  const bytes = Buffer.from(data.data_base64 as string, "base64");
  return new Response(bytes, {
    headers: {
      "Content-Type": String(data.content_type || "application/octet-stream"),
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": isPublicMediaBucket(bucket) ? "public, max-age=3600" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function DELETE(request: Request) {
  try {
    const viewerContext = await requireRole("viewer");
    const body = await request.json() as { bucket?: string; path?: string };
    const bucket = body.bucket ?? "";
    const path = body.path ?? "";
    const ctx = bucket === "avatars" ? viewerContext : await requireRole("agent");

    if (!allowedBucket(bucket) || !validPath(path)) {
      return NextResponse.json({ error: "Invalid media destination." }, { status: 400 });
    }
    if (!path.startsWith(`account-${ctx.accountId}/`)) {
      return NextResponse.json({ error: "Media path is outside your account." }, { status: 403 });
    }
    if (bucket === "avatars" && !path.startsWith(`account-${ctx.accountId}/${ctx.userId}/`)) {
      return NextResponse.json({ error: "Avatar path is outside your user folder." }, { status: 403 });
    }

    const result = await supabaseAdmin()
      .from("media_objects")
      .delete()
      .eq("account_id", ctx.accountId)
      .eq("bucket", bucket)
      .eq("object_path", path);

    if (result.error) {
      console.error("[media-delete] Neon delete failed:", result.error);
      return NextResponse.json({ error: "Media delete failed." }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
