import { buildGlassCssStyle } from "@tahoangphuc111/liquid-glass/ssr";
import Nav from "./nav";

export default function Layout({ children }) {
    const paint = buildGlassCssStyle({ theme: "light", engine: "css", radius: 17 });
    return (
        <html lang="en">
            <head><link rel="icon" href="data:," /></head>
            <body>
                <Nav />
                <main id="static" style={paint}>{children}</main>
            </body>
        </html>
    );
}
