import { createServerFn } from "@tanstack/react-start";
import { requireProjectReadContext } from "./middleware";
import { GoogleMapsService } from "@/server/features/local-seo/services/GoogleMapsService";
import { localProjectSchema } from "@/types/schemas/local-seo";
import { googleMapsViewportSchema } from "@/types/schemas/google-maps";

export const getLocalMapCopyright = createServerFn({ method: "POST" })
  .middleware(requireProjectReadContext)
  .validator(localProjectSchema.extend({ viewport: googleMapsViewportSchema }))
  .handler(({ data }) => GoogleMapsService.getCopyright(data.viewport));
