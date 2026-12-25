import qrcode from "qrcode-generator";

/** Always dark on white, whatever the theme, because some cameras can't read the reverse. */
export function Qr({ text, label, size = 240 }: { text: string; label: string; size?: number }) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  let path = "";
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return (
    <svg className="qr" role="img" aria-label={label} width={size} height={size} viewBox={`-4 -4 ${count + 8} ${count + 8}`} shapeRendering="crispEdges">
      <rect x={-4} y={-4} width={count + 8} height={count + 8} fill="#fff" /><path d={path} fill="#101c3a" />
    </svg>
  );
}
