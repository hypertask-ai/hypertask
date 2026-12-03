import React from 'react';

interface HighlightButtonProps {
 color: string;
 isActive: boolean;
 onClick: () => void;
}

const HighlightButton: React.FC<HighlightButtonProps> = ({ color, isActive, onClick }) => (
 <button onClick={onClick} className={isActive ? 'is-active' : ''}>
    <p
      style={{background:color}} 
      className={`p-2 rounded-full [.ht-square-corners_&]:rounded-[4px]`} />
 </button>
);

export default HighlightButton;