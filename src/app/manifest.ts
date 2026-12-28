import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "VTC — Valorant Twitch Clipper",
    short_name: "VTC",
    description:
      "All-in-one local Valorant Twitch live HUD indexer and post-match VOD clip finder.",
    start_url: "/",
    display: "standalone",
    background_color: "#0c0f15",
    theme_color: "#0c0f15",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
