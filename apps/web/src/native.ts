import { Capacitor } from '@capacitor/core';

export const isNativeAndroid = () => Capacitor.getPlatform() === 'android';

export async function exportNativeJson(name: string, json: string) {
  const { Directory, Encoding, Filesystem } = await import('@capacitor/filesystem');
  const file = {
    path: `VaultTerminal/${name.replace(/\.json$/i, '')}-${crypto.randomUUID()}.json`,
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
  };
  const result = await Filesystem.writeFile({ ...file, data: json, recursive: true });
  const saved = await Filesystem.readFile(file);
  if (saved.data !== json) {
    throw new Error('Содержимое файла не совпало с экспортом. Повторите сохранение.');
  }
  try {
    const { Share } = await import('@capacitor/share');
    if ((await Share.canShare()).value) {
      await Share.share({ title: 'Экспорт Vault Terminal', files: [result.uri] });
    }
  } catch {
    // Файл уже проверен. Отмена или сбой меню отправки не затрагивают копию.
  }
  return result.uri;
}
