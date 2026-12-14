package com.fleetdesk.common;

import org.slf4j.*;
import org.springframework.dao.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import java.util.Map;

@RestControllerAdvice
public class ApiErrors {
    private static final Logger LOG=LoggerFactory.getLogger(ApiErrors.class);

    @ExceptionHandler(Fault.class)
    ResponseEntity<?> business(Fault e) {
        return ResponseEntity.status(e.status).body(Map.of("error",e.getMessage()));
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    ResponseEntity<?> conflict() {
        return business(new Fault(409,"车牌重复或车辆已被占用，请刷新核对。"));
    }

    @ExceptionHandler(TransientDataAccessException.class)
    ResponseEntity<?> transientError() {
        return business(new Fault(503,"当前操作繁忙，请重试。"));
    }

    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<?> unavailable(DataAccessException e) {
        LOG.error("Database operation failed: {}",e.getClass().getName());
        return business(new Fault(503,"数据服务暂不可用，请联系管理员。"));
    }

    @ExceptionHandler({java.time.DateTimeException.class, NumberFormatException.class,
        org.springframework.http.converter.HttpMessageNotReadableException.class})
    ResponseEntity<?> invalid() {
        return business(new Fault(400,"请检查日期、编号和请求格式。"));
    }
}
