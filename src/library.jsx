// The component library the recipe card renders with: OpenUI's built-in
// openuiLibrary, plus a Tabs override and a warmer chart palette.
import { useState } from "react";
import { defineComponent } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { Tabs as TabsRoot, TabsList, TabsTrigger, TabsContent, createTheme, defaultLightTheme } from "@openuidev/react-ui";
import { z } from "zod/v4";
import { PhotoPrompt } from "../photo-prompt.mjs";

// OpenUI's Tabs jumps to whichever tab the model is writing into, so a recipe
// finishes on "Method". This version stays on the first tab (Ingredients)
// until the user picks another. Name, description and props match the built-in
// one, so the server's prompt (built from openuiLibrary) stays accurate.
const Tabs = defineComponent({
  name: "Tabs",
  description: "Tabbed container",
  props: z.object({ items: z.array(openuiLibrary.components.TabItem.ref) }),
  component: function FirstTabFirst({ props, renderNode }) {
    const items = (props.items ?? []).filter((item) => item?.props?.value != null);
    const [picked, setPicked] = useState(null);
    if (!items.length) return null;
    const active = items.some((i) => i.props.value === picked) ? picked : items[0].props.value;
    return (
      <TabsRoot value={active} onValueChange={setPicked}>
        <TabsList>
          {items.map((item) => (
            <TabsTrigger key={item.props.value} value={item.props.value} text={item.props.trigger} />
          ))}
        </TabsList>
        {items.map((item) => (
          <TabsContent key={item.props.value} value={item.props.value}>
            {renderNode(item.props.content)}
          </TabsContent>
        ))}
      </TabsRoot>
    );
  },
});

export const library = openuiLibrary.extend({ components: { add: [PhotoPrompt], override: [Tabs] } });

// The app's two-color system: the first food is always chili, the second
// always mint, and the fusion is ink. OpenUI picks series colors outward from
// the middle of a palette, so a three-color palette maps one-to-one onto the
// radar's series: first food, second food, fusion.
export const COLORS = { a: "#ff6b35", b: "#19b39a", ink: "#1d1e22" };
// OpenUI's text styles are `font:` shorthands with Inter baked in, not just
// the family tokens, so swap the family in every default token that names it.
const swapFont = Object.fromEntries(
  Object.entries(defaultLightTheme)
    .filter(([, v]) => typeof v === "string" && v.includes("Inter"))
    .map(([k, v]) => [k, v.replace(/"Inter",\s*sans-serif/g, "'Bricolage Grotesque', system-ui, sans-serif")]),
);
export const theme = createTheme({
  ...swapFont,
  defaultChartPalette: [COLORS.a, COLORS.b, COLORS.ink, "#8a8f99", "#c9ccc4"],
  radarChartPalette: [COLORS.a, COLORS.b, COLORS.ink],
});
