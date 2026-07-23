export function GeneratedSiteFrame({ src, inert = false }: { src?: string; inert?: boolean }) {
  return (
    <iframe
      id="site-frame"
      title="The shared generated website"
      src={src}
      inert={inert}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation allow-top-navigation-by-user-activation"
      allow="camera; microphone; geolocation; clipboard-read; clipboard-write; fullscreen"
    />
  );
}
