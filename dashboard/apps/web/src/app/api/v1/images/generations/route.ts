/** OpenAI image generation on Polar's keys (`lib/polar/compat/images.ts`). */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { createImages } from "@/lib/polar/compat/images";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(createImages);
