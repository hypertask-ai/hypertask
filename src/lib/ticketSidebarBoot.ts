import { AI_CHAT_SIDEBAR_DEFAULT_PX, AI_CHAT_SIDEBAR_MIN_PX } from "@/lib/configs/style.config";
import type { UserId } from "@/lib/ids";

export const TICKET_SIDEBAR_BOOT_CSS = `
html .app-shell-rail {
  width: var(--app-shell-rail-w, 48px);
}
html[data-ticket-sidebar] [data-ai-chat-slot] {
  display: block !important;
  width: var(--ticket-sidebar-width) !important;
  position: static !important;
  background-color: var(--bg-ai-chat);
}
html[data-ticket-sidebar="closed"] [data-ai-chat-slot] {
  display: contents !important;
}
html[data-ticket-sidebar="overlay"] [data-ai-chat-slot] {
  position: fixed !important;
  top: 0;
  right: 0;
  z-index: var(--z-sticky);
}
html[data-ticket-sidebar="reserved"] #gear,
html[data-ticket-sidebar="overlay"] #gear {
  --ai-chat-width: var(--ticket-sidebar-width) !important;
}
`;

export function buildTicketSidebarBootScript({
  keepClosed,
  overlayTicket,
  autoOpenSwitches = false,
  manualChat = false,
  userId = null,
}: {
  keepClosed: boolean;
  overlayTicket: boolean;
  autoOpenSwitches?: boolean;
  manualChat?: boolean;
  userId?: UserId | number | null;
}): string {
  return `(function(){try{
    var ticket=location.pathname.startsWith('/detail');
    if(!(ticket||(${manualChat}&&/^\\/(project|demo|my-tasks|inbox|calendar)(\\/|$)/.test(location.pathname)))||window.innerWidth<768)return;
    var s=JSON.parse(localStorage.getItem('recoil-persist')||'{}');
    if(!s||typeof s!=='object'||Array.isArray(s))return;
    var prefs=${autoOpenSwitches}?((s.aiChatAutoOpenPreferences||{})[${userId}]||null):null;
    var keepClosed=(${keepClosed}&&s.keepAiChatClosed===true)||
      (!!prefs&&prefs.aiChatOpenNewTickets===false&&prefs.aiChatOpenTickets===false&&prefs.aiChatOpenBoards===false);
    var open=s.isAiChatSidebarMode!==false&&!keepClosed&&
      (s.aiChatPinned===true||(s.openAiChatByDefault!==false&&s.aiChatAutoOpenSuppressed!==true));
    if(${manualChat}){
      try{
        var board=(/^\\/detail\\/project-(\\d+)/.exec(location.pathname)||[])[1]||
          (/^\\/project(\\/|$)/.test(location.pathname)&&new URLSearchParams(location.search).get('id'))||'all';
        var saved=JSON.parse(localStorage.getItem('aiChat.navigation.${userId}.docked.'+board+'.board')||'{}')||{};
        open=s.isAiChatSidebarMode!==false&&!keepClosed&&(sessionStorage.getItem('ht:aiChatOpen')==='1'||saved.open===true);
      }catch(e){open=false;}
    } else if(${autoOpenSwitches}){
      var enabled=prefs&&typeof prefs.aiChatOpenTickets==='boolean'?prefs.aiChatOpenTickets:
        s.keepAiChatClosed!==true&&Object.prototype.hasOwnProperty.call(s,'openAiChatByDefault')&&s.openAiChatByDefault===true;
      var samePage=s.aiChatAutoOpenPage==null||s.aiChatAutoOpenPage===String(${userId})+':'+location.pathname+':'+(new URLSearchParams(location.search).get('id')||'')+':'+(new URLSearchParams(location.search).get('view')||'');
      open=s.isAiChatSidebarMode!==false&&enabled&&!(samePage&&s.aiChatAutoOpenSuppressed===true);
    }
    var width=typeof s.aiChatSidebarWidthPx==='number'&&Number.isFinite(s.aiChatSidebarWidthPx)
      ?Math.max(s.aiChatSidebarWidthPx,${AI_CHAT_SIDEBAR_MIN_PX}):${AI_CHAT_SIDEBAR_DEFAULT_PX};
    var overlay=window.innerWidth<Math.max(768,width+(ticket&&${overlayTicket}?944:340));
    document.documentElement.style.setProperty('--ticket-sidebar-width',width+'px');
    document.documentElement.setAttribute('data-ticket-sidebar',!open?'closed':overlay?'overlay':'reserved');
  }catch(error){console.warn('[ticketSidebarBoot] Could not restore the sidebar state',error instanceof Error?error.message:String(error));}})();`;
}
