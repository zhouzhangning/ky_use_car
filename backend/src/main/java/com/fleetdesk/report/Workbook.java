package com.fleetdesk.report;

import org.apache.poi.ss.usermodel.*;
import org.apache.poi.xssf.streaming.SXSSFWorkbook;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Collectors;

public final class Workbook {
    private static final String[] COLUMNS={"单号","申请人","车牌","计划出发","预计返回","状态","用车事由","提交时间",
        "经办人","办理时间","实际取车","实际交还","验收人","验收时间","原因","超时分钟"};
    private Workbook() {}

    private static String value(String v) { return v==null?"":v; }
    private static String date(String v) { return value(v).replace('T',' '); }
    private static Object[] row(TripView r) {
        return new Object[]{"YC%05d".formatted(r.id()),r.person(),value(r.plate()),date(r.start()),date(r.end()),
            r.label(),r.purpose(),date(r.created()),value(r.manager()),date(r.assigned()),date(r.picked()),
            date(r.finished()),value(r.validator()),date(r.checked()),value(r.note()),r.delay()};
    }

    private static String csvCell(Object cell) {
        String s=Objects.toString(cell,"");
        String test=s.stripLeading().replace("\uFEFF","").stripLeading();
        if (!test.isEmpty() && "=+-@＝＋－＠{".indexOf(test.charAt(0))>=0) s="'"+s;
        return "\""+s.replace("\"","\"\"")+"\"";
    }

    private static void csvRow(StringBuilder s, Object[] row) {
        s.append(Arrays.stream(row).map(Workbook::csvCell).collect(Collectors.joining(","))).append("\r\n");
    }

    public static byte[] csv(ReportService.Report report) {
        StringBuilder s=new StringBuilder("\uFEFF");
        csvRow(s,COLUMNS);
        report.rows().forEach(t -> csvRow(s,row(t)));
        return s.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static void write(Sheet sheet, int index, Object[] values, CellStyle style) {
        Row row=sheet.createRow(index);
        for(int i=0;i<values.length;i++) {
            Cell c=row.createCell(i);
            if(values[i] instanceof Number n) c.setCellValue(n.doubleValue());
            else c.setCellValue(Objects.toString(values[i],""));
            if (style!=null) {
                c.setCellStyle(style);
                sheet.setColumnWidth(i,(i==6?40:21)*256);
            }
        }
    }

    // POI's streaming workbook provides style 0 without a named Normal style.
    // Register that name for spreadsheet readers that require a default style.
    private static void nameDefaultStyle(SXSSFWorkbook book) {
        var styles=book.getXSSFWorkbook().getStylesSource().getCTStylesheet();
        if (styles.isSetCellStyles()) return;
        String ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        try (var cursor=styles.newCursor()) {
            cursor.toEndToken();
            cursor.beginElement("cellStyles",ns);
            cursor.insertAttributeWithValue("count","1");
            cursor.beginElement("cellStyle",ns);
            cursor.insertAttributeWithValue("name","Normal");
            cursor.insertAttributeWithValue("xfId","0");
            cursor.insertAttributeWithValue("builtinId","0");
        }
    }

    public static byte[] excel(ReportService.Report report) throws IOException {
        try (SXSSFWorkbook book=new SXSSFWorkbook(100); ByteArrayOutputStream out=new ByteArrayOutputStream()) {
            nameDefaultStyle(book);
            CellStyle header=book.createCellStyle();
            Font font=book.createFont(); font.setBold(true); font.setColor(IndexedColors.WHITE.getIndex());
            header.setFont(font); header.setFillForegroundColor(IndexedColors.DARK_BLUE.getIndex());
            header.setFillPattern(FillPatternType.SOLID_FOREGROUND);
            Sheet rows=book.createSheet("用车明细"),stats=book.createSheet("按车辆汇总");
            rows.createFreezePane(2,1); stats.createFreezePane(1,1);
            write(rows,0,COLUMNS,header);
            write(stats,0,new String[]{"车牌","申请数","已归还","超时单数"},header);
            int i=1;
            for (TripView trip:report.rows()) write(rows,i++,row(trip),null);
            rows.setAutoFilter(new org.apache.poi.ss.util.CellRangeAddress(0,i-1,0,COLUMNS.length-1));
            i=1;
            for (var s:report.summary()) write(stats,i++,new Object[]{s.vehicle(),s.count(),s.completed(),s.late()},null);
            book.write(out);
            return out.toByteArray();
        }
    }
}
