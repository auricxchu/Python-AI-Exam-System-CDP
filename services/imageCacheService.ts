import { getIpc } from "./electronBridge";

export const resolveImageUrl = async (url: string): Promise<string> => {
  if (!url) return url;
  if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('appimg:') || url.startsWith('file:')) {
    return url;
  }
  const ipc = getIpc();
  if (!ipc) return url;

  try {
    const cached = await ipc.invoke('appimg-cache', url);
    return cached || url;
  } catch {
    return url;
  }
};
