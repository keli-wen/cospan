'use strict';
/* global CospanUI */
{
  const PIXEL_COSPAN_SVG =
    '<svg width="17" height="17" viewBox="0 0 20 20" fill="none" ' +
    'shape-rendering="crispEdges" aria-hidden="true">' +
    '<g fill="#3B35B5"><rect x="3" y="1" width="14" height="1"/>' +
    '<rect x="2" y="2" width="16" height="1"/>' +
    '<rect x="0" y="3" width="20" height="4"/><rect x="5" y="7" width="10" height="1"/>' +
    '<rect x="7" y="8" width="6" height="1"/><rect x="8" y="9" width="4" height="1"/>' +
    '<rect x="9" y="10" width="2" height="1"/><rect x="0" y="13" width="2" height="1"/>' +
    '<rect x="18" y="13" width="2" height="1"/><rect x="0" y="14" width="4" height="1"/>' +
    '<rect x="16" y="14" width="4" height="1"/><rect x="0" y="15" width="5" height="1"/>' +
    '<rect x="15" y="15" width="5" height="1"/><rect x="0" y="16" width="6" height="1"/>' +
    '<rect x="14" y="16" width="6" height="1"/><rect x="1" y="17" width="5" height="1"/>' +
    '<rect x="14" y="17" width="5" height="1"/><rect x="2" y="18" width="5" height="1"/>' +
    '<rect x="13" y="18" width="5" height="1"/><rect x="3" y="19" width="4" height="1"/>' +
    '<rect x="13" y="19" width="4" height="1"/></g>' +
    '<g fill="#4C46CC"><rect x="3" y="0" width="14" height="1"/>' +
    '<rect x="2" y="1" width="1" height="1"/>' +
    '<rect x="17" y="1" width="1" height="1"/><rect x="1" y="2" width="1" height="1"/>' +
    '<rect x="18" y="2" width="1" height="1"/></g>' +
    '<g fill="#00C48C"><rect x="0" y="7" width="5" height="1"/>' +
    '<rect x="0" y="8" width="7" height="1"/>' +
    '<rect x="0" y="9" width="8" height="1"/><rect x="0" y="10" width="9" height="1"/>' +
    '<rect x="0" y="11" width="10" height="1"/><rect x="0" y="12" width="9" height="1"/>' +
    '<rect x="2" y="13" width="6" height="1"/><rect x="4" y="14" width="4" height="1"/>' +
    '<rect x="5" y="15" width="3" height="1"/><rect x="6" y="16" width="1" height="2"/></g>' +
    '<g fill="#00B4FF"><rect x="15" y="7" width="5" height="1"/>' +
    '<rect x="13" y="8" width="7" height="1"/>' +
    '<rect x="12" y="9" width="8" height="1"/><rect x="11" y="10" width="9" height="1"/>' +
    '<rect x="10" y="11" width="10" height="1"/><rect x="11" y="12" width="9" height="1"/>' +
    '<rect x="12" y="13" width="6" height="1"/><rect x="12" y="14" width="4" height="1"/>' +
    '<rect x="12" y="15" width="3" height="1"/><rect x="13" y="16" width="1" height="2"/>' +
    '</g>' +
    '<g fill="#FFE03D"><rect x="9" y="12" width="2" height="1"/>' +
    '<rect x="8" y="13" width="4" height="3"/>' +
    '<rect x="7" y="16" width="6" height="4"/></g></svg>';

  const TARGET_PIXEL_SVGS = {
    agy:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#3D85FC"><rect x="9" y="8" width="1" height="1"/>' +
      '<rect x="10" y="9" width="1" height="1"/>' +
      '<rect x="10" y="10" width="2" height="1"/><rect x="11" y="11" width="2" height="1"/>' +
      '<rect x="12" y="12" width="2" height="1"/></g>' +
      '<g fill="#64B6F5"><rect x="6" y="8" width="1" height="1"/>' +
      '<rect x="4" y="10" width="2" height="1"/>' +
      '<rect x="4" y="11" width="1" height="1"/><rect x="2" y="12" width="2" height="1"/></g>' +
      '<g fill="#85C64E"><rect x="5" y="4" width="1" height="1"/>' +
      '<rect x="5" y="5" width="2" height="1"/>' +
      '<rect x="4" y="6" width="2" height="1"/><rect x="4" y="7" width="1" height="1"/>' +
      '<rect x="4" y="8" width="1" height="1"/></g>' +
      '<g fill="#F6912E"><rect x="7" y="2" width="2" height="1"/>' +
      '<rect x="7" y="3" width="2" height="1"/>' +
      '<rect x="7" y="4" width="2" height="1"/><rect x="8" y="5" width="1" height="1"/></g>' +
      '<g fill="#955FA5"><rect x="9" y="6" width="3" height="1"/>' +
      '<rect x="11" y="7" width="1" height="1"/>' +
      '<rect x="11" y="8" width="1" height="1"/></g>' +
      '<g fill="#EF5441"><rect x="9" y="3" width="1" height="1"/>' +
      '<rect x="9" y="4" width="2" height="1"/>' +
      '<rect x="9" y="5" width="2" height="1"/></g>' +
      '<g fill="#6C73D8"><rect x="9" y="7" width="2" height="1"/>' +
      '<rect x="10" y="8" width="1" height="1"/>' +
      '<rect x="11" y="9" width="1" height="1"/><rect x="12" y="10" width="1" height="1"/>' +
      '</g>' +
      '<g fill="#D9B031"><rect x="6" y="3" width="1" height="1"/>' +
      '<rect x="6" y="4" width="1" height="1"/>' +
      '<rect x="7" y="5" width="1" height="1"/></g>' +
      '<g fill="#43AEAA"><rect x="6" y="6" width="1" height="1"/>' +
      '<rect x="5" y="7" width="2" height="1"/>' +
      '<rect x="5" y="8" width="1" height="1"/><rect x="4" y="9" width="2" height="1"/>' +
      '<rect x="3" y="10" width="1" height="1"/><rect x="3" y="11" width="1" height="1"/>' +
      '</g></svg>',
    codex:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#B1A7FF"><rect x="6" y="1" width="4" height="1"/>' +
      '<rect x="5" y="2" width="6" height="1"/>' +
      '<rect x="5" y="3" width="10" height="1"/></g>' +
      '<g fill="#8FA2FF"><rect x="4" y="4" width="12" height="1"/>' +
      '<rect x="2" y="5" width="15" height="1"/>' +
      '<rect x="1" y="6" width="16" height="1"/><rect x="1" y="7" width="16" height="1"/></g>' +
      '<g fill="#6E89FF"><rect x="1" y="8" width="5" height="1"/>' +
      '<rect x="8" y="8" width="9" height="1"/>' +
      '<rect x="1" y="9" width="6" height="1"/><rect x="9" y="9" width="9" height="1"/>' +
      '<rect x="2" y="10" width="6" height="1"/><rect x="10" y="10" width="9" height="1"/>' +
      '<rect x="3" y="11" width="4" height="1"/><rect x="9" y="11" width="10" height="1"/>' +
      '</g>' +
      '<g fill="#5064FF"><rect x="3" y="12" width="3" height="1"/>' +
      '<rect x="8" y="12" width="3" height="1"/>' +
      '<rect x="15" y="12" width="4" height="1"/><rect x="3" y="13" width="16" height="1"/>' +
      '<rect x="3" y="14" width="15" height="1"/><rect x="4" y="15" width="12" height="1"/>' +
      '</g>' +
      '<g fill="#3941FF"><rect x="5" y="16" width="10" height="1"/>' +
      '<rect x="9" y="17" width="6" height="1"/>' +
      '<rect x="10" y="18" width="4" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="6" y="8" width="2" height="1"/>' +
      '<rect x="7" y="9" width="2" height="1"/>' +
      '<rect x="8" y="10" width="2" height="1"/><rect x="7" y="11" width="2" height="1"/>' +
      '<rect x="6" y="12" width="2" height="1"/><rect x="11" y="12" width="4" height="1"/>' +
      '</g></svg>',
    claude:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#D97757"><rect x="2" y="3" width="12" height="1"/>' +
      '<rect x="2" y="4" width="12" height="1"/>' +
      '<rect x="2" y="5" width="2" height="1"/><rect x="5" y="5" width="6" height="1"/>' +
      '<rect x="12" y="5" width="2" height="1"/><rect x="2" y="6" width="2" height="1"/>' +
      '<rect x="5" y="6" width="6" height="1"/><rect x="12" y="6" width="2" height="1"/>' +
      '<rect x="0" y="7" width="16" height="1"/><rect x="0" y="8" width="16" height="1"/>' +
      '<rect x="2" y="9" width="12" height="1"/><rect x="2" y="10" width="12" height="1"/>' +
      '<rect x="3" y="11" width="1" height="1"/><rect x="5" y="11" width="1" height="1"/>' +
      '<rect x="10" y="11" width="1" height="1"/><rect x="12" y="11" width="1" height="1"/>' +
      '<rect x="3" y="12" width="1" height="1"/><rect x="5" y="12" width="1" height="1"/>' +
      '<rect x="10" y="12" width="1" height="1"/><rect x="12" y="12" width="1" height="1"/>' +
      '</g></svg>',
    dsh:
      '<svg width="17" height="15" viewBox="0 0 22 20" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#5B6E8C"><rect x="10" y="2" width="2" height="1"/>' +
      '<rect x="15" y="2" width="1" height="1"/>' +
      '<rect x="4" y="3" width="7" height="1"/><rect x="15" y="3" width="2" height="1"/>' +
      '<rect x="20" y="3" width="2" height="1"/><rect x="2" y="4" width="5" height="1"/>' +
      '<rect x="15" y="4" width="1" height="1"/><rect x="19" y="4" width="2" height="1"/>' +
      '<rect x="1" y="5" width="3" height="1"/><rect x="1" y="6" width="2" height="1"/></g>' +
      '<g fill="#4285F4"><rect x="7" y="4" width="5" height="1"/>' +
      '<rect x="16" y="4" width="2" height="1"/>' +
      '<rect x="21" y="4" width="1" height="1"/><rect x="4" y="5" width="9" height="1"/>' +
      '<rect x="16" y="5" width="5" height="1"/><rect x="3" y="6" width="11" height="1"/>' +
      '<rect x="16" y="6" width="4" height="1"/><rect x="0" y="7" width="15" height="1"/>' +
      '<rect x="16" y="7" width="3" height="1"/><rect x="0" y="8" width="2" height="1"/>' +
      '<rect x="5" y="8" width="7" height="1"/><rect x="14" y="8" width="4" height="1"/>' +
      '<rect x="0" y="9" width="2" height="1"/><rect x="7" y="9" width="6" height="1"/>' +
      '<rect x="15" y="9" width="3" height="1"/><rect x="0" y="10" width="2" height="1"/>' +
      '<rect x="8" y="10" width="3" height="1"/><rect x="12" y="10" width="2" height="1"/>' +
      '<rect x="15" y="10" width="3" height="1"/><rect x="9" y="11" width="5" height="1"/>' +
      '<rect x="10" y="12" width="3" height="1"/></g>' +
      '<g fill="#2554A8"><rect x="0" y="11" width="2" height="1"/>' +
      '<rect x="14" y="11" width="3" height="1"/>' +
      '<rect x="1" y="12" width="2" height="1"/><rect x="13" y="12" width="3" height="1"/>' +
      '<rect x="1" y="13" width="2" height="1"/><rect x="11" y="13" width="4" height="1"/>' +
      '<rect x="2" y="14" width="2" height="1"/><rect x="7" y="14" width="2" height="1"/>' +
      '<rect x="12" y="14" width="4" height="1"/><rect x="3" y="15" width="14" height="1"/>' +
      '<rect x="4" y="16" width="9" height="1"/><rect x="6" y="17" width="6" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="2" y="8" width="3" height="1"/>' +
      '<rect x="12" y="8" width="2" height="1"/>' +
      '<rect x="2" y="9" width="5" height="1"/><rect x="13" y="9" width="2" height="1"/>' +
      '<rect x="2" y="10" width="6" height="1"/><rect x="11" y="10" width="1" height="1"/>' +
      '<rect x="14" y="10" width="1" height="1"/><rect x="2" y="11" width="7" height="1"/>' +
      '<rect x="3" y="12" width="7" height="1"/><rect x="3" y="13" width="8" height="1"/>' +
      '<rect x="4" y="14" width="3" height="1"/><rect x="9" y="14" width="3" height="1"/>' +
      '</g></svg>',
    grok:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#475569"><rect x="4" y="0" width="12" height="1"/>' +
      '<rect x="2" y="1" width="2" height="1"/>' +
      '<rect x="16" y="1" width="2" height="1"/><rect x="1" y="2" width="1" height="2"/>' +
      '<rect x="18" y="2" width="1" height="2"/><rect x="0" y="4" width="1" height="6"/>' +
      '<rect x="19" y="4" width="1" height="6"/></g>' +
      '<g fill="#334155"><rect x="4" y="1" width="12" height="1"/>' +
      '<rect x="0" y="10" width="1" height="6"/>' +
      '<rect x="19" y="10" width="1" height="6"/><rect x="1" y="16" width="1" height="2"/>' +
      '<rect x="18" y="16" width="1" height="2"/><rect x="2" y="18" width="2" height="1"/>' +
      '<rect x="16" y="18" width="2" height="1"/><rect x="4" y="19" width="12" height="1"/>' +
      '</g>' +
      '<g fill="#1E293B"><rect x="2" y="2" width="16" height="1"/>' +
      '<rect x="2" y="3" width="14" height="1"/>' +
      '<rect x="17" y="3" width="1" height="1"/><rect x="1" y="4" width="7" height="1"/>' +
      '<rect x="13" y="4" width="2" height="1"/><rect x="17" y="4" width="2" height="1"/>' +
      '<rect x="1" y="5" width="5" height="1"/><rect x="12" y="5" width="2" height="1"/>' +
      '<rect x="16" y="5" width="3" height="1"/><rect x="1" y="6" width="4" height="2"/>' +
      '<rect x="8" y="6" width="5" height="1"/><rect x="7" y="7" width="5" height="1"/>' +
      '<rect x="15" y="6" width="4" height="2"/><rect x="1" y="8" width="3" height="2"/>' +
      '<rect x="6" y="8" width="5" height="1"/><rect x="13" y="8" width="1" height="1"/>' +
      '<rect x="6" y="9" width="4" height="1"/><rect x="12" y="9" width="2" height="1"/>' +
      '<rect x="16" y="8" width="3" height="2"/></g>' +
      '<g fill="#0F172A"><rect x="1" y="10" width="3" height="2"/>' +
      '<rect x="6" y="10" width="3" height="1"/>' +
      '<rect x="11" y="10" width="3" height="1"/><rect x="6" y="11" width="8" height="1"/>' +
      '<rect x="16" y="10" width="3" height="2"/><rect x="1" y="12" width="4" height="2"/>' +
      '<rect x="7" y="12" width="6" height="1"/><rect x="7" y="13" width="5" height="1"/>' +
      '<rect x="15" y="12" width="4" height="2"/><rect x="1" y="14" width="3" height="1"/>' +
      '<rect x="6" y="14" width="2" height="1"/><rect x="14" y="14" width="5" height="1"/>' +
      '<rect x="1" y="15" width="2" height="1"/><rect x="5" y="15" width="2" height="1"/>' +
      '<rect x="12" y="15" width="7" height="1"/><rect x="2" y="16" width="1" height="1"/>' +
      '<rect x="4" y="16" width="14" height="1"/><rect x="2" y="17" width="16" height="1"/>' +
      '<rect x="4" y="18" width="12" height="1"/></g>' +
      '<g fill="#CBD5E1"><rect x="12" y="4" width="1" height="1"/>' +
      '<rect x="9" y="10" width="1" height="1"/>' +
      '<rect x="7" y="15" width="1" height="1"/></g>' +
      '<g fill="#FFFFFF"><rect x="16" y="3" width="1" height="1"/>' +
      '<rect x="8" y="4" width="4" height="1"/>' +
      '<rect x="15" y="4" width="2" height="1"/><rect x="6" y="5" width="6" height="1"/>' +
      '<rect x="14" y="5" width="2" height="1"/><rect x="5" y="6" width="3" height="1"/>' +
      '<rect x="13" y="6" width="2" height="1"/><rect x="5" y="7" width="2" height="1"/>' +
      '<rect x="12" y="7" width="3" height="1"/><rect x="4" y="8" width="2" height="4"/>' +
      '<rect x="11" y="8" width="2" height="1"/><rect x="10" y="9" width="2" height="1"/>' +
      '<rect x="10" y="10" width="1" height="1"/><rect x="14" y="8" width="2" height="4"/>' +
      '<rect x="5" y="12" width="2" height="2"/><rect x="13" y="12" width="2" height="1"/>' +
      '<rect x="12" y="13" width="3" height="1"/><rect x="4" y="14" width="2" height="1"/>' +
      '<rect x="8" y="14" width="6" height="1"/><rect x="3" y="15" width="2" height="1"/>' +
      '<rect x="8" y="15" width="4" height="1"/><rect x="3" y="16" width="1" height="1"/>' +
      '</g></svg>',
    kiro:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<path fill="#804CDB" d="M3 0h10v1h2v2h1v10h-1v2h-2v1H3v-1H1v-2H0V3h1V1h2Z"/>' +
      '<path fill="#7445C5" d="M0 6h16v7h-1v2h-2v1H3v-1H1v-2H0Z"/>' +
      '<path fill="#653FAB" d="M0 11h16v2h-1v2h-2v1H3v-1H1v-2H0Z"/>' +
      '<path fill="#FFF" d="M7 2h3v1h2v2h1v5h-1v2h-1v1h-1v1H8v-1H7v1H5v-3H3V9h1V5h1V3h2Z"/>' +
      '<path fill="#10091B" d="M8 5h1v2H8zM10 5h1v2h-1z"/>' +
      '</svg>',
    pi:
      '<svg width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<path fill="#5B39A4" d="M2 0h12v1h1v1h1v12h-1v1h-1v1H2v-1H1v-1H0V2h1V1h1z"/>' +
      '<path fill="#FFF" d="M3 4h10v2h-2v5h1v1H9V6H7v6H5V6H3z"/>' +
      '</svg>',
    flow:
      '<svg width="16" height="16" viewBox="0 0 20 20" shape-rendering="crispEdges" ' +
      'aria-hidden="true">' +
      '<g fill="#3B35B5"><rect x="3" y="1" width="14" height="1"/>' +
      '<rect x="2" y="2" width="16" height="1"/>' +
      '<rect x="0" y="3" width="20" height="14"/><rect x="1" y="17" width="18" height="1"/>' +
      '<rect x="2" y="18" width="16" height="1"/><rect x="3" y="19" width="14" height="1"/>' +
      '</g>' +
      '<g fill="#4C46CC"><rect x="3" y="0" width="14" height="1"/>' +
      '<rect x="2" y="1" width="1" height="1"/>' +
      '<rect x="17" y="1" width="1" height="1"/><rect x="1" y="2" width="1" height="1"/>' +
      '<rect x="18" y="2" width="1" height="1"/></g>' +
      '<g fill="#9DB0FF"><rect x="4" y="8" width="1" height="1"/>' +
      '<rect x="5" y="7" width="1" height="1"/>' +
      '<rect x="4" y="11" width="1" height="1"/><rect x="5" y="12" width="1" height="1"/>' +
      '<rect x="9" y="4" width="1" height="1"/><rect x="10" y="3" width="1" height="1"/>' +
      '<rect x="9" y="15" width="1" height="1"/><rect x="10" y="16" width="1" height="1"/>' +
      '<rect x="9" y="7" width="1" height="1"/><rect x="10" y="8" width="1" height="1"/>' +
      '<rect x="9" y="12" width="1" height="1"/><rect x="10" y="11" width="1" height="1"/>' +
      '<rect x="14" y="5" width="1" height="2"/><rect x="15" y="7" width="1" height="1"/>' +
      '<rect x="14" y="9" width="2" height="1"/><rect x="14" y="13" width="1" height="2"/>' +
      '<rect x="15" y="12" width="1" height="1"/></g>' +
      '<rect x="1" y="9" width="3" height="2" fill="#FFFFFF"/>' +
      '<rect x="6" y="5" width="3" height="3" fill="#00C48C"/>' +
      '<rect x="6" y="12" width="3" height="3" fill="#00B4FF"/>' +
      '<rect x="11" y="2" width="3" height="3" fill="#00C48C"/>' +
      '<rect x="11" y="9" width="3" height="2" fill="#FFFFFF"/>' +
      '<rect x="11" y="15" width="3" height="3" fill="#00B4FF"/>' +
      '<rect x="16" y="8" width="3" height="4" fill="#FFE03D"/></svg>',
  };

  // Pixel art only answers "who": rendered at its native grid, 1 art pixel = 1 CSS pixel.
  function pixelIconMarkup(target) {
    const raw = Object.hasOwn(TARGET_PIXEL_SVGS, target)
      ? TARGET_PIXEL_SVGS[target]
      : PIXEL_COSPAN_SVG;
    const vb = /viewBox="0 0 (\d+) (\d+)"/u.exec(raw);
    if (!vb) return raw;
    return raw.replace(/width="[\d.]+" height="[\d.]+"/u, `width="${vb[1]}" height="${vb[2]}"`);
  }

  // One thin-line icon set (16px grid, 1.5px stroke, currentColor). Pixel art stays reserved
  // for the brand logo and the target identity icons.
  const ICON = {
    clock: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8h3"/>',
    branch:
      '<circle cx="4.5" cy="3.75" r="1.5"/><circle cx="4.5" cy="12.25" r="1.5"/>' +
      '<circle cx="11.5" cy="3.75" r="1.5"/><path d="M4.5 5.25v5.5m7-5.5c0 3.5-7 2-7 5.5"/>',
    files:
      '<path d="M4.25 2.25h5l3.5 3.5v6.75c0 .75-.5 1.25-1.25 1.25H4.25C3.5 13.75 3 13.25 3 ' +
      '12.5v-9c0-.75.5-1.25 1.25-1.25Zm5 0v3.5h3.5M5.5 8.25h4.75m-4.75 2.5h3.75"/>',
    check: '<path d="m3 8.25 3.25 3.25L13 4.75"/>',
    'chevron-right': '<path d="M6.25 4.5 9.75 8l-3.5 3.5"/>',
    'arrow-left': '<path d="M13.25 8H2.75M7 3.75 2.75 8 7 12.25"/>',
    refresh: '<path d="M13.75 8A5.75 5.75 0 1 1 8 2.25c1.75 0 3.5.75 4.75 2.5m0-2.5v2.5h-2.5"/>',
    list:
      '<path d="M6.25 4h7m-7 4h7m-7 4h7"/>' +
      '<circle cx="3" cy="4" r=".75" fill="currentColor" stroke="none"/>' +
      '<circle cx="3" cy="8" r=".75" fill="currentColor" stroke="none"/>' +
      '<circle cx="3" cy="12" r=".75" fill="currentColor" stroke="none"/>',
    message:
      '<path d="M4.25 2.75h7.5a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2H7l-2.75 2.5v-2.5a2 2 0 0 ' +
      '1-2-2v-4.5a2 2 0 0 1 2-2Z"/>',
    reply:
      '<path d="M5 3.25c-1.25.5-1.75 1.5-1.75 2.75m5-2.75C7 3.75 6.5 4.75 6.5 6m3.25 ' +
      '0h3.5m-10 3.25h10m-10 3.25h7.5"/>',
    continue: '<path d="M3.5 3.25v4.5a2 2 0 0 0 2 2h7.25m-3.5-3.5 3.5 3.5-3.5 3.5"/>',
    trash:
      '<path d="M2.75 4.5h10.5M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5m1.75 0-.5 ' +
      '8.25a1.5 1.5 0 0 1-1.5 1.5h-4.5a1.5 1.5 0 0 1-1.5-1.5l-.5-8.25"/>',
    stop:
      '<rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.75" fill="currentColor" ' +
      'stroke="none"/>',
    'status-done': '<circle cx="8" cy="8" r="5.75"/><path d="m5 8.25 2 2 4-4"/>',
    'status-error': '<circle cx="8" cy="8" r="5.75"/><path d="m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5"/>',
    'status-blocked':
      '<circle cx="8" cy="8" r="5.75"/><path d="M8 5.25v3"/>' +
      '<circle cx="8" cy="10.75" r=".75" fill="currentColor" stroke="none"/>',
    'status-canceled': '<circle cx="8" cy="8" r="5.75"/><path d="M5.25 8h5.5"/>',
    'status-pending': '<circle cx="8" cy="8" r="5.75"/>',
    'status-running': '<path d="M13.75 8A5.75 5.75 0 1 1 8 2.25"/>',
  };

  function iconSvg(name, size = 16, cls = '') {
    const klass = cls ? ` class="${cls}"` : '';
    return (
      `<svg${klass} width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" ` +
      'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
      `stroke-linejoin="round" aria-hidden="true">${ICON[name] || ''}</svg>`
    );
  }

  const VEC = {
    chevron: iconSvg('chevron-right', 13),
    back: iconSvg('arrow-left', 15),
    tasks: iconSvg('list', 15),
    refresh: iconSvg('refresh', 14),
    branch: iconSvg('branch', 12),
    query: iconSvg('message', 13),
    reply: iconSvg('reply', 13),
    cont: iconSvg('continue', 13),
    files: iconSvg('files', 13),
    clock: iconSvg('clock', 12),
    trash: iconSvg('trash', 13),
    stop: iconSvg('stop', 12),
  };

  const CHECK_INLINE_SVG = iconSvg('check', 12);

  function statusKey(status) {
    const s = String(status || 'done').toLowerCase();
    if (s === 'running' || s === 'queued') return 'running';
    if (s === 'error' || s === 'crashed') return 'error';
    if (s === 'canceled' || s === 'cancelled') return 'canceled';
    if (s === 'attention' || s === 'blocked') return 'attention';
    return 'done';
  }

  // The only motion on the board is the running spinner (disabled by prefers-reduced-motion).
  const STATUS_ICON = {
    done: 'status-done',
    error: 'status-error',
    attention: 'status-blocked',
    canceled: 'status-canceled',
  };

  function statusMarkup(status, size = 14) {
    const key = statusKey(status);
    const open =
      `<svg class="cospan-st" data-st="${key}" width="${size}" height="${size}" ` +
      'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
    if (key === 'running') {
      return (
        `${open}<circle cx="8" cy="8" r="5.75" stroke-opacity="0.22"/>` +
        `<g class="cospan-spinner">${ICON['status-running']}</g></svg>`
      );
    }
    return `${open}${ICON[STATUS_ICON[key]]}</svg>`;
  }

  // Stage glyphs on the spine: the same rings, never animated (the job row carries the spinner).
  const STAGE_ICON = {
    done: 'status-done',
    running: 'status-pending',
    blocked: 'status-blocked',
    error: 'status-error',
    canceled: 'status-canceled',
    skipped: 'status-canceled',
    predicted: 'status-pending',
  };

  function stageGlyphMarkup(state) {
    const name = STAGE_ICON[state] || 'status-pending';
    const dot = state === 'running' ? '<circle cx="8" cy="8" r="2.25" fill="currentColor"/>' : '';
    return (
      `<svg class="cospan-stage-glyph" data-st="${state}" width="16" height="16" ` +
      'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}${dot}</svg>`
    );
  }

  CospanUI.icons = {
    pixelIconMarkup,
    VEC,
    CHECK_INLINE_SVG,
    statusKey,
    statusMarkup,
    stageGlyphMarkup,
  };
}
