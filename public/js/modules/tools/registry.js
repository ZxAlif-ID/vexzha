export const TOOL_REGISTRY = [
  { id: 'origin-lens', name: 'Origin Lens', category: 'discovery', highlight: true, icon: 'lens', desc: 'Trace original photo, video, audio, or anime source.' },
  { id: 'media-sniffer', name: 'Live Sniffer', category: 'discovery', icon: 'sniffer', desc: 'Intercept hidden video & HLS streams in WebView.' },
  { id: 'link-resolver', name: 'Link Resolver', category: 'discovery', icon: 'link', desc: 'Unwrap Safelinku/shortlinks & strip trackers.' },
  { id: 'username-checker', name: 'User & Domain Check', category: 'discovery', icon: 'search', desc: 'Check 25+ platforms + 9 TLDs via Cloudflare DoH.' },
  { id: 'tiktok-finder', name: 'TikTok Profile', category: 'discovery', icon: 'search', desc: 'Inspect public handle bio, counts & avatar.' },

  { id: 'video-compressor', name: 'Video Compressor', category: 'media', icon: 'video', desc: 'Shrink size on-device while keeping audio intact.' },
  { id: 'fps-converter', name: 'FPS Converter', category: 'media', icon: 'sliders', desc: 'Resample 24, 30, or 60 fps smoothly with duration fix.' },
  { id: 'audio-extractor', name: 'Audio Extractor', category: 'media', icon: 'audio', desc: 'Extract M4A/WAV audio tracks from local videos.' },
  { id: 'hls-merger', name: 'HLS .m3u8 Merger', category: 'media', icon: 'download', desc: 'Download & fuse .m3u8 playlists into one file.' },

  { id: 'image-converter', name: 'Image Converter', category: 'document', icon: 'gallery', desc: 'Convert PNG, JPG, WebP & resize cleanly offline.' },
  { id: 'images-to-pdf', name: 'Images to PDF', category: 'document', icon: 'layers', desc: 'Pack PNG, JPG & WebP into one multi-page PDF.' },
  { id: 'pdf-to-images', name: 'PDF to Images', category: 'document', icon: 'pdf', desc: 'Render crisp pages as PNG or JPG via native PdfRenderer.' },
  { id: 'pdf-compressor', name: 'PDF Compressor', category: 'document', icon: 'pdf', desc: 'Shrink document size with Screen/Balanced presets.' },

  { id: 'exif-scrubber', name: 'EXIF & GPS Scrubber', category: 'privacy', icon: 'shield', desc: 'Inspect C2PA/GPS & strip camera metadata offline.' },
  { id: 'waguri-diagnostics', name: 'Engines & Diagnostics', category: 'privacy', icon: 'activity', desc: 'Cloud share decoder, Waguri/Companion & crash logs.' }
];
