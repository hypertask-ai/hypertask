import { parseClientCookies, setClientCookie } from "@/lib/clientCookies";
import { currentUserAtom } from '@/store';
import { useRecoilState } from '@/lib/state';


const useFunnelCookies = () => {
    const [currentUser] = useRecoilState(currentUserAtom);

    const cookies = parseClientCookies();
    const isFunnelUser = cookies.is_funnel_user === 'true' || cookies.funnel === 'true';
    const funnelTutorialCompleted = cookies.funnel_tutorial_completed === 'true';
    const isLoggedIn = !!currentUser;

    const markTutorialCompleted = () => {
        setClientCookie('funnel_tutorial_completed', 'true', {
                maxAge: 60 * 60 * 24 * 30,
                path: '/',
                secure: process.env.NODE_ENV === 'production',
                sameSite: 'lax'
              });
    }

    return {
        isFunnelUser,
        isFunnelUserAndTutorialCompleted:funnelTutorialCompleted,
        isLoggedIn,
        isFunnelUserAndNotCompleted: isFunnelUser && !funnelTutorialCompleted && !currentUser,
        markTutorialCompleted
    }

}

export default useFunnelCookies