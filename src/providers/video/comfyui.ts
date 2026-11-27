import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { VideoProvider, VideoResult } from "../../schema/providers.js";

export class ComfyUIVideo implements VideoProvider {
  private baseUrl: string;
  private workflowPath: string;

  readonly supportedDurations = Array.of(5, 8, 10);

  constructor(
    baseUrl: string = process.env["COMFYUI_URL"] ?? "http://docker.internal",
    workflowPath: string = process.env["COMFYUI_VIDEO_WORKFLOW"] ??
      path.join(process.cwd(), "workflows", "video.json"),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.workflowPath = workflowPath;
  }

  async generate(opts: {
    sourceImage: Buffer;
    prompt: string;
    durationSeconds?: number;
    aspectRatio?: string;
    negativePrompt?: string;
  }): Promise<VideoResult> {
    const durationSeconds = opts.durationSeconds ?? 5;
    const workflow = JSON.parse(fs.readFileSync(this.workflowPath, "utf-8"));

    const loadImageNode = (Object.values(workflow) as Record<string, any>[]).find(
      (n) => n.class_type === "LoadImage" && n.inputs && "image" in n.inputs,
    );
    if (loadImageNode && opts.sourceImage?.length > 0) {
      const form = new FormData();
      const filename = `openreels-src-${Date.now()}.png`;
      form.append("image", new Blob([new Uint8Array(opts.sourceImage)], { type: "image/png" }), filename);
      form.append("overwrite", "true");

      await fetch("http://host.docker.internal:11434/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gemma4-json", keep_alive: 0 }),
      }).catch(() => {});

      const uploadRes = await fetch(`${this.baseUrl}/upload/image`, {
        method: "POST",
        body: form,
      });
      if (!uploadRes.ok) throw new Error(`ComfyUI /upload/image failed: ${uploadRes.status}`);
      const uploaded = (await uploadRes.json()) as { name: string };
      loadImageNode.inputs.image = uploaded.name;
    }

	// 1. Prompt injection: node "6350" (video_2k_api.json) or "153" (video_api.json)
    if (workflow["6350"]?.inputs && "value" in workflow["6350"].inputs) {
      workflow["6350"].inputs.value = opts.prompt;
    } else if (workflow["153"]?.inputs && "prompt" in workflow["153"].inputs) {
      workflow["153"].inputs.prompt = opts.prompt;
    }

    // 2. Seed injection: node "6327" (video_2k_api.json) or "151" (video_api.json)
    if (workflow["6327"]?.inputs && "seed" in workflow["6327"].inputs) {
      workflow["6327"].inputs.seed = Math.floor(Math.random() * 1_000_000_000_000);
    } else if (workflow["151"]?.inputs && "noise_seed" in workflow["151"].inputs) {
      workflow["151"].inputs.noise_seed = Math.floor(Math.random() * 1_000_000_000_000);
    }

    // 3. Duration injection (seconds): node "6342" (video_2k_api.json) or "155" (video_api.json)
    if (workflow["6342"]?.inputs && "value" in workflow["6342"].inputs) {
      workflow["6342"].inputs.value = durationSeconds;
    } else if (workflow["155"]?.inputs && "value" in workflow["155"].inputs) {
      workflow["155"].inputs.value = durationSeconds;
    }

    const res = await fetch(`${this.baseUrl}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow }),
    });
    if (!res.ok) throw new Error(`ComfyUI /prompt failed: ${res.status} ${await res.text()}`);
    const { prompt_id } = (await res.json()) as { prompt_id: string };

    const outputs = await this.waitForOutputs(prompt_id);

    // 4. Output media: prefer node "6606" (2K upscaled VHS_VideoCombine), then "6541" / "92"
    const primaryOut = outputs["6606"] ?? outputs["6541"] ?? outputs["92"] ?? {};
    const allMedia = [
      ...(primaryOut.gifs ?? []),
      ...(primaryOut.videos ?? []),
      ...(primaryOut.images ?? []),
      ...Object.values(outputs).flatMap((n: any) => [
        ...(n.gifs ?? []),
        ...(n.videos ?? []),
        ...(n.images ?? []),
      ]),
    ];
    const media = allMedia.at(0);

    if (!media) {
      throw new Error("ComfyUI MiniMax H3 workflow completed but returned no video output");
    }

    const viewUrl = `${this.baseUrl}/view?filename=${encodeURIComponent(media.filename)}&subfolder=${encodeURIComponent(media.subfolder ?? "")}&type=${encodeURIComponent(media.type ?? "output")}`;
    const vidRes = await fetch(viewUrl);
    if (!vidRes.ok) throw new Error(`ComfyUI video /view failed: ${vidRes.status}`);

    const tmpPath = path.join(os.tmpdir(), `openreels-minimax-${Date.now()}.mp4`);
    await fsp.writeFile(tmpPath, Buffer.from(await vidRes.arrayBuffer()));
    return { filePath: tmpPath, durationSeconds };
  }

  private async waitForOutputs(promptId: string, timeoutMs = 1_500_000): Promise<Record<string, any>> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await fetch(`${this.baseUrl}/history/${promptId}`);
      if (res.ok) {
        const data = (await res.json()) as Record<string, any>;
        if (data[promptId]?.status?.completed) {
          return data[promptId].outputs ?? {};
        }
        if (data[promptId]?.status?.status_str === "error") {
          throw new Error(`ComfyUI video execution error: ${JSON.stringify(data[promptId].status)}`);
        }
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`ComfyUI video generation timed out after ${timeoutMs / 1000}s`);
  }
}
