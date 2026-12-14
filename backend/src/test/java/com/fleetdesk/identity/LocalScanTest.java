package com.fleetdesk.identity;

import com.fleetdesk.dingtalk.ScanGateway;
import org.springframework.mock.web.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import java.time.Instant;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class LocalScanTest {
    @Test void callbackRequiresUnexpiredStateOnce() throws Exception {
        assertFalse(new LocalScan.Attempt("ok",Instant.now().minusSeconds(10)).valid("ok"));
        var gateway=mock(ScanGateway.class);
        var members=mock(MemberMapper.class);
        var db=mock(JdbcTemplate.class);
        var controller=new LocalScan(gateway,db,null,members);
        var req=new MockHttpServletRequest();
        var session=req.getSession();
        session.setAttribute("attempt",new LocalScan.Attempt("real",Instant.now().plusSeconds(30)));
        req.setParameter("state","wrong");
        req.setParameter("authCode","abc");
        var rejected=new MockHttpServletResponse();
        controller.complete(req,rejected);
        assertEquals("/#login-state",rejected.getHeader("Location"));
        verifyNoInteractions(gateway);
        when(gateway.account("abc")).thenReturn(new ScanGateway.Account("verified","本人"));
        when(members.byDingId("verified")).thenReturn(new Actor("scan-owner","本人",true,1));
        req.setParameter("state","real");
        var success=new MockHttpServletResponse();
        controller.complete(req,success);
        assertEquals("/",success.getHeader("Location"));
        assertEquals("scan-owner",req.getSession().getAttribute("uid"));
        var replay=new MockHttpServletResponse();
        controller.complete(req,replay);
        assertEquals("/#login-state",replay.getHeader("Location"));
        verify(gateway,times(1)).account("abc");
    }

    @Test void refusesOtherIdentityAndWrongOrg() throws Exception {
        var gateway=mock(ScanGateway.class);
        var db=mock(JdbcTemplate.class);
        var members=mock(MemberMapper.class);
        var controller=new LocalScan(gateway,db,null,members);
        when(gateway.account("org")).thenThrow(new ScanGateway.Denied("org"));
        when(gateway.account("owner")).thenReturn(new ScanGateway.Account("other","同名"));
        when(db.queryForObject("SELECT COUNT(*) FROM member",Integer.class)).thenReturn(1);
        for(String cause:new String[]{"org","owner"}){
            var req=new MockHttpServletRequest();
            req.getSession().setAttribute("attempt",new LocalScan.Attempt("real",Instant.now().plusSeconds(30)));
            req.setParameter("state","real");
            req.setParameter("code",cause);
            var res=new MockHttpServletResponse();
            controller.complete(req,res);
            assertEquals("/#login-"+cause,res.getHeader("Location"));
            assertNull(req.getSession(false));
        }
    }
}
