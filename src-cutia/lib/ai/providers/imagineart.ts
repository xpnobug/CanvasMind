import type {
	AIImageProvider,
	AIVideoProvider,
	ImageGenerationRequest,
	ImageGenerationResult,
	VideoGenerationRequest,
	VideoTaskResult,
	VideoTaskStatus,
} from "./types";

// ImagineArt generations are asynchronous: submit a job, then poll its
// status until it completes. The API allows browser calls with an
// Authorization header, so this provider talks to it directly instead of
// going through the /api/ai proxy the other providers use.
const API_BASE = "https://api.imagine.art/v1";
const IMAGE_MODEL = "imagineart-2.0";
const IMAGE_EDIT_MODEL = "imagineart-2.0-edit";
const VIDEO_MODEL = "happy-wan";
const VIDEO_FRAMES_MODEL = "happy-wan-frames";

const POLL_INTERVAL_MS = 5000;
const MAX_POLL_ATTEMPTS = 120;

// Aspect ratios each model accepts, from the public model catalog.
// Anything else the canvas passes is left out rather than sent upstream
// to be rejected.
const IMAGE_ASPECT_RATIOS = new Set([
	"1:1",
	"9:16",
	"16:9",
	"4:3",
	"3:4",
	"2:3",
	"3:2",
	"21:9",
	"4:5",
	"5:4",
]);
const VIDEO_ASPECT_RATIOS = new Set([
	"16:9",
	"4:3",
	"1:1",
	"3:4",
	"9:16",
	"21:9",
]);
const VIDEO_RESOLUTIONS = new Set(["480P", "720P", "1080P"]);

interface GenerationStatus {
	id?: string;
	status?: string;
	images?: Array<{ url?: string }>;
	videos?: Array<{ url?: string }>;
	error?: string | { message?: string };
}

async function apiRequest({
	path,
	apiKey,
	body,
}: {
	path: string;
	apiKey: string;
	body?: Record<string, unknown>;
}): Promise<GenerationStatus> {
	const response = await fetch(`${API_BASE}${path}`, {
		method: body ? "POST" : "GET",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${apiKey}`,
		},
		body: body ? JSON.stringify(body) : undefined,
	});

	if (!response.ok) {
		const errorText = await response.text();
		throw new Error(
			`ImagineArt API error: ${response.status} - ${errorText}`,
		);
	}

	const result = await response.json();
	return (result.data ?? {}) as GenerationStatus;
}

function errorMessage({ data }: { data: GenerationStatus }): string {
	if (typeof data.error === "string" && data.error) {
		return data.error;
	}
	if (data.error && typeof data.error === "object" && data.error.message) {
		return data.error.message;
	}
	return "ImagineArt generation failed";
}

function sleep({ ms }: { ms: number }): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForGeneration({
	id,
	apiKey,
	pollIntervalMs = POLL_INTERVAL_MS,
	maxAttempts = MAX_POLL_ATTEMPTS,
}: {
	id: string;
	apiKey: string;
	pollIntervalMs?: number;
	maxAttempts?: number;
}): Promise<GenerationStatus> {
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		if (attempt > 0) {
			await sleep({ ms: pollIntervalMs });
		}
		const data = await apiRequest({
			path: `/generations/${id}/status`,
			apiKey,
		});
		if (data.status === "completed") {
			return data;
		}
		if (data.status === "failed") {
			throw new Error(errorMessage({ data }));
		}
	}
	throw new Error("ImagineArt generation timed out");
}

async function submitGeneration({
	kind,
	model,
	input,
	apiKey,
}: {
	kind: "image" | "video";
	model: string;
	input: Record<string, unknown>;
	apiKey: string;
}): Promise<string> {
	const data = await apiRequest({
		path: `/${kind}/generate`,
		apiKey,
		body: { model, input },
	});
	if (!data.id) {
		throw new Error("ImagineArt API returned no generation ID");
	}
	return data.id;
}

function normalizeStatus({ status }: { status?: string }): VideoTaskStatus {
	switch ((status ?? "").toLowerCase()) {
		case "completed":
		case "succeeded":
			return "succeeded";
		case "failed":
			return "failed";
		case "cancelled":
		case "canceled":
			return "cancelled";
		case "running":
		case "processing":
			return "running";
		default:
			return "pending";
	}
}

export const imagineArtImageProvider: AIImageProvider = {
	id: "imagineart",
	name: "ImagineArt",
	description: "ImagineArt API - ImagineArt 2.0 image generation",

	async generateImage({
		request,
		apiKey,
	}: {
		request: ImageGenerationRequest;
		apiKey: string;
	}): Promise<ImageGenerationResult[]> {
		if (!apiKey) {
			throw new Error("ImagineArt API key is not configured");
		}

		const input: Record<string, unknown> = { prompt: request.prompt };
		if (
			request.aspectRatio &&
			IMAGE_ASPECT_RATIOS.has(request.aspectRatio)
		) {
			input.aspect_ratio = request.aspectRatio;
		}

		let model = IMAGE_MODEL;
		if (request.referenceImageUrl) {
			if (!/^https?:\/\//.test(request.referenceImageUrl)) {
				throw new Error(
					"ImagineArt reference images must be http(s) URLs",
				);
			}
			model = IMAGE_EDIT_MODEL;
			input.image_urls = [request.referenceImageUrl];
		}

		const id = await submitGeneration({
			kind: "image",
			model,
			input,
			apiKey,
		});
		const data = await waitForGeneration({ id, apiKey });

		const images = (data.images ?? [])
			.filter((item) => item.url)
			.map((item) => ({ url: item.url as string }));
		if (images.length === 0) {
			throw new Error("ImagineArt API returned no images");
		}
		return images;
	},
};

export const imagineArtVideoProvider: AIVideoProvider = {
	id: "imagineart",
	name: "ImagineArt",
	description: "ImagineArt API - Happy Wan video generation",

	async submitVideoTask({
		request,
		apiKey,
	}: {
		request: VideoGenerationRequest;
		apiKey: string;
	}): Promise<VideoTaskResult> {
		if (!apiKey) {
			throw new Error("ImagineArt API key is not configured");
		}

		const input: Record<string, unknown> = { prompt: request.prompt };
		if (
			request.aspectRatio &&
			VIDEO_ASPECT_RATIOS.has(request.aspectRatio)
		) {
			input.aspect_ratio = request.aspectRatio;
		}
		if (request.resolution && VIDEO_RESOLUTIONS.has(request.resolution)) {
			input.resolution = request.resolution;
		}
		if (request.duration !== undefined) {
			input.duration = Math.min(45, Math.max(2, request.duration));
		}

		let model = VIDEO_MODEL;
		if (request.referenceImageUrl) {
			if (!/^https?:\/\//.test(request.referenceImageUrl)) {
				throw new Error(
					"ImagineArt reference images must be http(s) URLs",
				);
			}
			model = VIDEO_FRAMES_MODEL;
			input.image_url = request.referenceImageUrl;
		}

		const taskId = await submitGeneration({
			kind: "video",
			model,
			input,
			apiKey,
		});
		return { taskId, status: "pending" };
	},

	async getVideoTask({
		taskId,
		apiKey,
	}: {
		taskId: string;
		apiKey: string;
	}): Promise<VideoTaskResult> {
		if (!apiKey) {
			throw new Error("ImagineArt API key is not configured");
		}

		const data = await apiRequest({
			path: `/generations/${taskId}/status`,
			apiKey,
		});
		const status = normalizeStatus({ status: data.status });

		const result: VideoTaskResult = { taskId, status };
		if (status === "succeeded") {
			result.videoUrl = data.videos?.find((item) => item.url)?.url;
		}
		if (status === "failed") {
			result.error = errorMessage({ data });
		}
		return result;
	},
};
