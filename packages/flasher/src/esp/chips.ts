/**
 * Espressif chips the ROM loader can identify by the magic value at CHIP_DETECT_MAGIC_REG
 * (0x40001000), as esptool does. ArduPilot builds for ESP32 and ESP32-S3.
 */
export interface EspChip {
  name: string;
  magic: number[];
  /** Where the second-stage bootloader goes. */
  bootloaderOffset: number;
  /** chip_id in an image's extended header (offset 12), to refuse images for another chip. */
  imageChipId: number;
  /** The ROM's FLASH_BEGIN takes a 5th word (encrypted flag) on ESP32-S2 and later. */
  beginHasEncryptFlag: boolean;
}

export const ESP_CHIPS: EspChip[] = [
  { name: 'ESP32', magic: [0x00f01d83], bootloaderOffset: 0x1000, imageChipId: 0, beginHasEncryptFlag: false },
  { name: 'ESP32-S2', magic: [0x000007c6], bootloaderOffset: 0x1000, imageChipId: 2, beginHasEncryptFlag: true },
  { name: 'ESP32-S3', magic: [0x00000009], bootloaderOffset: 0x0, imageChipId: 9, beginHasEncryptFlag: true },
  { name: 'ESP32-C3', magic: [0x6921506f, 0x1b31506f, 0x4881606f, 0x4361606f], bootloaderOffset: 0x0, imageChipId: 5, beginHasEncryptFlag: true },
];
export const CHIP_DETECT_MAGIC_REG = 0x40001000;
export const ESP8266_MAGIC = 0xfff0c101;

export const chipByMagic = (magic: number): EspChip | undefined => ESP_CHIPS.find((c) => c.magic.includes(magic >>> 0));
export const chipNameById = (id: number): string => ESP_CHIPS.find((c) => c.imageChipId === id)?.name ?? `chip id ${id}`;

/** USB VID of Espressif's own USB (USB-Serial/JTAG on ESP32-S3/C3), which needs a different reset sequence. */
export const ESPRESSIF_USB_VID = 0x303a;
