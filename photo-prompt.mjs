// An invisible OpenUI component: Claude uses it to describe the dish's photo.
// It renders nothing on the card; the client reads its text and sends it to
// fal.ai. Shared by the server (prompt) and the browser (renderer), so both
// know the same component. No JSX, so plain Node can import it.
import { defineComponent } from "@openuidev/react-lang";
import { z } from "zod/v4";

export const PhotoPrompt = defineComponent({
  name: "PhotoPrompt",
  description:
    "Invisible. A plain, concrete description of what a photo of the finished dish shows, used to generate that photo.",
  props: z.object({
    description: z
      .string()
      .describe(
        "1-2 sentences: the plated dish as a camera sees it. Name each visible component with its shape, color and texture, including the visible parts of BOTH source foods. Literal words only: no dish names, puns or metaphors.",
      ),
  }),
  component: () => null,
});
