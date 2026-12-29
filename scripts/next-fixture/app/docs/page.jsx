"use client";
import { Suspense, startTransition, useRef, useState } from "react";
import { useLiquidGlass } from "@tahoangphuc111/liquid-glass/react";

function Surface({ pending, onMove }) {
    const ref = useRef(null);
    const { setDragOffset } = useLiquidGlass(ref, {
        engine: "css", draggable: "free", pill: true,
        onDragChange: () => onMove(pending ? "updated" : "initial"),
    });
    return <button ref={ref} onClick={() => setDragOffset(5, 8, false)}>Move</button>;
}

function Gate({ pending }) {
    if (pending && !pending.done) {
        window.reachedGate = true;
        throw pending.promise;
    }
    return <span>{pending ? "Committed" : "Ready"}</span>;
}

export default function Page() {
    const [pending, setPending] = useState(null);
    const [last, setLast] = useState("");
    const begin = () => {
        const request = {};
        request.promise = new Promise(resolve => {
            window.completeTransition = () => {
                request.done = true;
                resolve();
            };
        });
        startTransition(() => setPending(request));
    };
    return <>
        <button onClick={begin}>Begin</button>
        <Suspense fallback="Loading">
            <Surface pending={pending} onMove={setLast} />
            <Gate pending={pending} />
        </Suspense>
        <output>{last}</output>
    </>;
}
