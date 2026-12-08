"use client"
import type { CSSProperties } from "react"
import styles from "@/styles/loadingspinner1.module.css"

interface LoadingSpinner1Props {
  size?: number
  thickness?: number
  color?: string
  className?: string
  style?: CSSProperties
}

type LoadingSpinner1Style = CSSProperties & {
  "--size": string
  "--thickness": string
  "--color": string
}

const LoadingSpinner1 = ({ size = 80, thickness = 8, color = "#fff", className = "", style = {} }: LoadingSpinner1Props) => {
  const spinnerStyle: LoadingSpinner1Style = {
    ...style,
    "--size": `${size}px`,
    "--thickness": `${thickness}px`,
    "--color": color,
  }

  return (
    <div
      className={`${styles.lds_ring} ${className ?? ''}`}
      style={spinnerStyle}
    >
      <div></div>
      <div></div>
      <div></div>
      <div></div>
    </div>
  )
}

export default LoadingSpinner1
