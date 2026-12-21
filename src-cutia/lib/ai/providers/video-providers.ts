import { imagineArtVideoProvider } from "./imagineart";
import { seedanceProvider } from "./seedance";
import type { AIVideoProvider } from "./types";

export const VIDEO_PROVIDERS: AIVideoProvider[] = [
	seedanceProvider,
	imagineArtVideoProvider,
];
