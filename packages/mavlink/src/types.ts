export type WireType =
  | 'char' | 'int8_t' | 'uint8_t' | 'int16_t' | 'uint16_t'
  | 'int32_t' | 'uint32_t' | 'float' | 'int64_t' | 'uint64_t' | 'double';

/** [name, type, byte offset, array length (0 = scalar)] */
export type FieldMeta = readonly [string, WireType, number, number];

export interface MessageMeta {
  id: number;
  name: string;
  crcExtra: number;
  /** Payload length without extension fields (MAVLink v1 length). */
  baseLength: number;
  /** Payload length including extensions. */
  length: number;
  fields: readonly FieldMeta[];
}
