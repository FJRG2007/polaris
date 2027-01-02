/** What may be saved as a look: exactly an outfit and a glider of the catalog. */

import { z } from "zod";
import { GLIDER_IDS, OUTFIT_IDS } from "./catalog";

export const lookSchema = z
    .object({ outfit: z.enum(OUTFIT_IDS), glider: z.enum(GLIDER_IDS) })
    .strict();
