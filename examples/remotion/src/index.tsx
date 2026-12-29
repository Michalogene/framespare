import React from "react";
import { AbsoluteFill, Audio, Composition, Easing, Img, Sequence, interpolate, random, registerRoot, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import film from "./film.json";

const ink = "#0b1020";
const Backdrop: React.FC<{ hue: number }> = ({ hue }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ background: ink, overflow: "hidden" }}>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} style={{ position: "absolute", width: "60%", height: "90%", left: `${20 * i - 10 + Math.sin(frame / 50 + i) * 6}%`, top: `${Math.cos(frame / 43 + i * 2) * 20}%`, background: `radial-gradient(closest-side, hsl(${hue + i * 24} 85% ${38 + i * 4}% / .6), transparent)` }} />
      ))}
    </AbsoluteFill>
  );
};
const Words: React.FC<{ text: string; size?: number; delay?: number }> = ({ text, size = 120, delay = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0 .28em", fontSize: size, fontWeight: 700, letterSpacing: "-.03em", lineHeight: 1.05 }}>
      {text.split(" ").map((w, i) => {
        const s = spring({ frame: frame - delay - i * 4, fps, config: { damping: 16 } });
        return <span key={i} style={{ transform: `translateY(${(1 - s) * 70}px)`, opacity: s, filter: `blur(${Math.max(0, 1 - s) * 14}px)` }}>{w}</span>;
      })}
    </div>
  );
};
type Scene = (typeof film.scenes)[number];
const Title: React.FC<Scene> = (s) => (
  <AbsoluteFill style={{ padding: 140, justifyContent: "center" }}>
    <Img src={staticFile("mark.svg")} style={{ width: 120, marginBottom: 40 }} />
    <Words text={s.title} size={150} />
    <div style={{ marginTop: 30, opacity: 0.8 }}><Words text={s.note} size={48} delay={14} /></div>
  </AbsoluteFill>
);
const Bars: React.FC<Scene> = (s) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ padding: 120 }}>
      <Words text={s.title} size={90} />
      <div style={{ display: "flex", alignItems: "flex-end", gap: 18, height: 560, marginTop: 60 }}>
        {Array.from({ length: 24 }, (_, i) => {
          const h = spring({ frame: frame - i * 2, fps, config: { damping: 18 } }) * (25 + random(`${s.title}${i}`) * 75);
          return <div key={i} style={{ flex: 1, height: `${h}%`, borderRadius: 12, background: `linear-gradient(hsl(${s.hue + i * 3} 90% 65%), hsl(${s.hue + i * 3} 90% 45%))`, boxShadow: `0 12px 50px hsl(${s.hue} 90% 50% / .45)` }} />;
        })}
      </div>
    </AbsoluteFill>
  );
};
const Cards: React.FC<Scene> = (s) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ padding: 120, perspective: 1600 }}>
      <Words text={s.title} size={90} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 28, marginTop: 60, transform: `rotateX(${interpolate(frame, [0, 90], [28, 8], { extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) })}deg) rotateY(${Math.sin(frame / 60) * 8}deg)` }}>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} style={{ height: 230, borderRadius: 26, padding: 26, fontSize: 30, background: "rgba(255,255,255,.1)", border: "1px solid rgba(255,255,255,.25)", backdropFilter: "blur(12px)", boxShadow: "0 30px 70px rgba(0,0,0,.4)", transform: `translateZ(${Math.sin(frame / 20 + i) * 30}px)` }}>
            {s.note} {i + 1}
            <div style={{ marginTop: 20, fontSize: 60, fontWeight: 700 }}>{Math.round(interpolate(frame, [i * 4, 50 + i * 4], [0, 100 + i * 37], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }))}</div>
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
const kinds = { title: Title, bars: Bars, cards: Cards } as const;
const FADE = 12;
const Fade: React.FC<{ first: boolean; children: React.ReactNode }> = ({ first, children }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: first ? 1 : interpolate(frame, [0, FADE], [0, 1], { extrapolateRight: "clamp" }) }}>{children}</AbsoluteFill>;
};
const starts = film.scenes.map((_, i) => film.scenes.slice(0, i).reduce((n, s) => n + s.frames - FADE, 0));
const total = film.scenes.reduce((n, s) => n + s.frames - FADE, FADE);

const Film: React.FC = () => (
  <AbsoluteFill style={{ background: ink, color: "white", fontFamily: "Inter, Arial, sans-serif" }}>
    {film.scenes.map((s, i) => {
      const Kind = kinds[s.kind as keyof typeof kinds];
      return (
        <Sequence key={i} from={starts[i]} durationInFrames={s.frames}>
          <Fade first={i === 0}><Backdrop hue={s.hue} /><Kind {...s} /></Fade>
        </Sequence>
      );
    })}
    <Audio src={staticFile("bed.wav")} volume={0.5} />
  </AbsoluteFill>
);
registerRoot(() => <Composition id="Film" component={Film} width={1920} height={1080} fps={30} durationInFrames={total} />);
