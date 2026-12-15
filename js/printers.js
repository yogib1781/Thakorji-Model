// The printer list, filament list, and starting settings for slicing.
// Bed sizes are in millimeters: w = left-right, d = front-back, h = how tall it can print.
// flavor tells the slicer which "dialect" of printer instructions to write:
//   marlin  = most Creality / Anycubic / Sovol / Artillery printers (loads the saved bed map with M420)
//   prusa   = Prusa printers (measures the bed with G29 first)
//   klipper = printers running Klipper firmware
//   bambu   = Bambu Lab printers: they only take print files made by Bambu Studio
export const PRINTERS = [
  { id: 'bambu-a1mini', name: 'Bambu Lab A1 mini', w: 180, d: 180, h: 180, flavor: 'bambu' },
  { id: 'bambu-a1', name: 'Bambu Lab A1', w: 256, d: 256, h: 256, flavor: 'bambu' },
  { id: 'bambu-p1s', name: 'Bambu Lab P1S / P1P', w: 256, d: 256, h: 256, flavor: 'bambu' },
  { id: 'bambu-x1c', name: 'Bambu Lab X1 Carbon', w: 256, d: 256, h: 256, flavor: 'bambu' },
  { id: 'prusa-mk4', name: 'Prusa MK4 / MK4S', w: 250, d: 210, h: 220, flavor: 'prusa' },
  { id: 'prusa-mini', name: 'Prusa MINI+', w: 180, d: 180, h: 180, flavor: 'prusa' },
  { id: 'ender3v2', name: 'Creality Ender-3 V2', w: 220, d: 220, h: 250, flavor: 'marlin', retract: 5 },
  { id: 'ender3v3se', name: 'Creality Ender-3 V3 SE', w: 220, d: 220, h: 250, flavor: 'marlin' },
  { id: 'ender3s1', name: 'Creality Ender-3 S1', w: 220, d: 220, h: 270, flavor: 'marlin' },
  { id: 'k1', name: 'Creality K1 / K1C', w: 220, d: 220, h: 250, flavor: 'klipper' },
  { id: 'neptune4', name: 'Elegoo Neptune 4 / 4 Pro', w: 225, d: 225, h: 265, flavor: 'klipper' },
  { id: 'kobra2', name: 'Anycubic Kobra 2 / Kobra 2 Neo', w: 220, d: 220, h: 250, flavor: 'marlin' },
  { id: 'sv06', name: 'Sovol SV06', w: 220, d: 220, h: 250, flavor: 'marlin' },
  { id: 'sidewinder', name: 'Artillery Sidewinder X2', w: 300, d: 300, h: 400, flavor: 'marlin' },
  { id: 'ad5m', name: 'Flashforge Adventurer 5M', w: 220, d: 220, h: 220, flavor: 'klipper' },
  { id: 'voron24', name: 'Voron 2.4 (350 mm)', w: 350, d: 350, h: 340, flavor: 'klipper' },
  { id: 'custom', name: 'My printer isn’t listed', w: 220, d: 220, h: 250, flavor: 'marlin', custom: true },
];

export const FILAMENTS = {
  PLA: { label: 'PLA (easiest)', nozzle: 210, bed: 60, fan: 100, density: 1.24 },
  PETG: { label: 'PETG (tougher)', nozzle: 240, bed: 75, fan: 40, density: 1.27 },
  ABS: { label: 'ABS (needs a closed printer)', nozzle: 250, bed: 100, fan: 0, density: 1.04 },
  TPU: { label: 'TPU (bendy)', nozzle: 225, bed: 45, fan: 60, density: 1.21 },
};

export const QUALITY = [
  { label: 'Extra fine (0.08 mm)', value: 0.08 },
  { label: 'Fine (0.12 mm)', value: 0.12 },
  { label: 'Standard (0.16 mm)', value: 0.16 },
  { label: 'Normal (0.20 mm)', value: 0.2 },
  { label: 'Draft (0.24 mm)', value: 0.24 },
  { label: 'Super draft (0.28 mm)', value: 0.28 },
];

export const DEFAULTS = {
  printerId: 'ender3v2',
  custom: { w: 220, d: 220, h: 250, flavor: 'marlin' },
  filament: 'PLA',
  layerHeight: 0.2,
  walls: 2,
  infill: 15,
  pattern: 'grid',
  topLayers: 4,
  bottomLayers: 3,
  supports: false,
  adhesion: 'skirt',
  speed: 60,
  // advanced
  nozzle: 0.4,
  lineWidth: 0.42,
  firstLayerHeight: 0.2,
  firstLayerSpeed: 25,
  outerWallSpeed: 40,
  travelSpeed: 150,
  nozzleTemp: null, // null = use the filament's own temperature
  bedTemp: null,
  fan: null,
  retractLength: 0.8,
  retractSpeed: 40,
  filamentDiameter: 1.75,
  brimWidth: 5,
};
