import { useState, StrictMode } from "react";
import { LiquidGlass, LiquidGlassSlider, LiquidGlassSwitch } from "@tahoangphuc111/liquid-glass/react";
import { buildGlassCssStyle } from "@tahoangphuc111/liquid-glass/ssr";

export function App() {
    const [tab, select] = useState("a");
    const [value, adjust] = useState(17);
    return <StrictMode>
        <aside style={buildGlassCssStyle({ radius: 17 })}>Static</aside>
        <LiquidGlass engine="css" radius={value} as="article" id="surface">{tab}</LiquidGlass>
        <LiquidGlassSlider engine="css" aria-label="radius" value={value} onValueChange={adjust} />
        <LiquidGlassSwitch engine="css" value={tab} onChange={select} items={[
            { value: "a", label: "Tab A" }, { value: "b", label: "Tab B" },
        ]} />
    </StrictMode>;
}
