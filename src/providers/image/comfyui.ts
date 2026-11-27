import * as fs from "node:fs";
import * as path from "node:path";
import type { ImageProvider } from "../../schema/providers.js";

export class ComfyUIImage implements ImageProvider {
  private baseUrl: string;
  private workflowPath: string;

  constructor(
    baseUrl: string = process.env["COMFYUI_URL"] ?? "http://docker.internal",
    workflowPath: string = process.env["COMFYUI_IMAGE_WORKFLOW"] ??
      path.join(process.cwd(), "workflows", "image.json"),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.workflowPath = workflowPath;
  }

  async generate(prompt: string, style?: string): Promise<Buffer> {
    const fullPrompt = style
      ? `${prompt}. Style: ${style}. Vertical portrait orientation, 9:16 aspect ratio. No text, no watermarks.`
      : `${prompt}. Vertical portrait orientation, 9:16 aspect ratio. No text, no watermarks.`;

    const workflow = JSON.parse(fs.readFileSync(this.workflowPath, "utf-8"));

    if (workflow["63"]?.inputs && "value" in workflow["63"].inputs) {
      workflow["63"].inputs.value = fullPrompt;
    }
    if (workflow["53"]?.inputs && "seed" in workflow["53"].inputs) {
      workflow["53"].inputs.seed = Math.floor(Math.random() * 1_000_000_000_000);
    }

    const res = await fetch(`${this.baseUrl}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow }),
    });
    if (!res.ok) throw new Error(`ComfyUI /prompt failed: ${res.status} ${await res.text()}`);
    const { prompt_id } = (await res.json()) as { prompt_id: string };

    const outputs = await this.waitForOutputs(prompt_id);
    const allImages = [
      ...(outputs["29"]?.images ?? []),
      ...Object.values(outputs).flatMap((n: any) => n.images ?? []),
    ];
    const img = allImages.at(0);
    if (!img) {
      throw new Error("ComfyUI Krea2 workflow completed but returned no images");
    }

    const viewUrl = `${this.baseUrl}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder ?? "")}&type=${encodeURIComponent(img.type ?? "output")}`;
    const imgRes = await fetch(viewUrl);
    if (!imgRes.ok) throw new Error(`ComfyUI /view failed: ${imgRes.status}`);
    return Buffer.from(await imgRes.arrayBuffer());
  }

  private async waitForOutputs(promptId: string, timeoutMs = 1000_000): Promise<Record<string, any>> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await fetch(`${this.baseUrl}/history/${promptId}`);
      if (res.ok) {
        const data = (await res.json()) as Record<string, any>;
        if (data[promptId]?.status?.completed) {
          return data[promptId].outputs ?? {};
        }
        if (data[promptId]?.status?.status_str === "error") {
          throw new Error(`ComfyUI execution error: ${JSON.stringify(data[promptId].status)}`);
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error(`ComfyUI image generation timed out after ${timeoutMs / 1000}s`);
  }
}
