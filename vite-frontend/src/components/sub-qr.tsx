import { useRef, useState } from "react";
import { Button } from "@heroui/button";
import { toast } from "react-hot-toast";
import { QRCodeSVG } from "qrcode.react";

/**
 * 订阅链接二维码。
 *
 * 手机端(小火箭 / v2rayNG / Clash)大多支持扫码直接添加订阅,
 * 比让车友在手机上手打一长串 token 靠谱得多。
 *
 * 注意:二维码底色写死白色、码点写死黑色 —— 跟着主题走的话深色模式下
 * 会变成"黑底白码",不少手机相机扫不出来(反色码不是所有解码器都认)。
 *
 * 图能直接下载/复制:以前只能截屏,截出来带背景、还容易裁歪。
 * 现在用的是 SVG,先序列化再按 2 倍画到 canvas 上导 PNG。
 */
export function SubQr({ url, size = 200, fileName = "订阅二维码" }: { url: string; size?: number; fileName?: string }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "copy">("");

  /** SVG → 2 倍分辨率 PNG Blob(白底,和屏幕上看到的一模一样) */
  const toPngBlob = async (): Promise<Blob> => {
    const svg = boxRef.current?.querySelector("svg");
    if (!svg) throw new Error("二维码还没渲染出来");
    const clone = svg.cloneNode(true) as SVGElement;
    if (!clone.getAttribute("xmlns")) {
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }
    const xml = new XMLSerializer().serializeToString(clone);
    const dataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("二维码转图片失败"));
      img.src = dataUrl;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = size * scale;
    canvas.height = size * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持 canvas");
    // 白底:透明背景的 PNG 很多看图软件会显示成黑底,扫不出来
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("生成图片失败"))), "image/png");
    });
  };

  const handleSave = async () => {
    setBusy("save");
    try {
      const blob = await toPngBlob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = `${fileName}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      toast.success("已保存图片");
    } catch (e: any) {
      toast.error(e?.message || "保存失败");
    } finally {
      setBusy("");
    }
  };

  const handleCopy = async () => {
    setBusy("copy");
    try {
      const blob = await toPngBlob();
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
        toast.error("这个浏览器不支持复制图片,请用「保存图片」");
        return;
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast.success("图片已复制,可以直接粘贴");
    } catch (e: any) {
      toast.error(e?.message || "复制失败,请用「保存图片」");
    } finally {
      setBusy("");
    }
  };

  if (!url) return null;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="bg-white p-3 rounded-lg shadow-sm">
        <div ref={boxRef}>
          <QRCodeSVG value={url} size={size} level="M" bgColor="#ffffff" fgColor="#000000" />
        </div>
      </div>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="flat" isLoading={busy === "save"} onPress={handleSave}>
          下载图片
        </Button>
        <Button size="sm" variant="flat" isLoading={busy === "copy"} onPress={handleCopy}>
          复制图片
        </Button>
      </div>
      <div className="text-xs text-default-400">手机客户端扫这个码直接添加订阅</div>
    </div>
  );
}

/**
 * 「📱 扫码」按钮 + 就地展开的二维码。
 * 用在一屏里有多条线路的地方(我的订阅 / 用户管理的订阅线路),
 * 不用弹窗——那两处本身就在弹窗里,嵌套弹窗容易出焦点问题。
 */
export function SubQrToggle({ url, size = 180, fileName }: { url: string; size?: number; fileName?: string }) {
  const [open, setOpen] = useState(false);
  if (!url) return null;
  return (
    <div className="flex flex-col gap-2 items-start">
      <Button size="sm" variant="flat" onPress={() => setOpen(!open)}>
        {open ? "收起二维码" : "📱 扫码"}
      </Button>
      {open && <SubQr url={url} size={size} fileName={fileName} />}
    </div>
  );
}
