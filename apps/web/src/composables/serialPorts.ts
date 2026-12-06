import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { isWebSerialSupported } from '@gcs/transport';

/** Ports the user has already granted, kept current as devices are plugged and unplugged. */
export function useGrantedPorts(onConnect?: (port: SerialPort) => void) {
  const ports = shallowRef<SerialPort[]>([]);
  const refresh = async () => {
    if (isWebSerialSupported()) ports.value = await navigator.serial.getPorts();
  };
  const connected = (ev: Event) => {
    void refresh();
    onConnect?.(ev.target as SerialPort);
  };
  onMounted(() => {
    void refresh();
    if (!isWebSerialSupported()) return;
    navigator.serial.addEventListener('connect', connected);
    navigator.serial.addEventListener('disconnect', refresh);
  });
  onBeforeUnmount(() => {
    if (!isWebSerialSupported()) return;
    navigator.serial.removeEventListener('connect', connected);
    navigator.serial.removeEventListener('disconnect', refresh);
  });
  return { ports, refresh };
}
