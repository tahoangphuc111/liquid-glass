"use client";
import Link from "next/link";
import { LiquidGlassSwitch } from "@tahoangphuc111/liquid-glass/next";

export default function Nav() {
    return <LiquidGlassSwitch engine="css" prefetch={false} linkComponent={Link} items={[
        { value: "home", href: "/", label: "Home" },
        { value: "docs", href: "/docs", label: "Docs" },
        { value: "no", href: "/secret", label: "Disabled", disabled: true },
    ]} />;
}
