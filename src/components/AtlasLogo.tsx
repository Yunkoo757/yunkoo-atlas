import { ICON_HERO } from '@/icons/iconSize'

/** 与产品名一起出现的装饰图标，桌面构建使用相对资源路径。 */
export function AtlasLogo({ size = ICON_HERO }: { size?: number }) {
  return <img src={`${import.meta.env.BASE_URL}favicon.svg`} width={size} height={size} alt="" />
}
