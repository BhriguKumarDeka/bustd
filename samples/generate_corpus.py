from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import cv2
import numpy as np
from PIL import Image


CORPUS_DIR = Path(__file__).resolve().parent / "packages"
MANIFEST_PATH = Path(__file__).resolve().parent / "manifest.json"


def _draw_panel(
    path: Path,
    *,
    width: int = 1200,
    height: int = 900,
    bg_color: tuple[int, int, int] = (245, 245, 242),
    text_color: tuple[int, int, int] = (25, 25, 25),
    lines: List[tuple[str, tuple[int, int], float, int]],
    blur_ksize: int = 0,
    glare_rect: tuple[int, int, int, int] | None = None,
    low_contrast: bool = False,
    jpeg_quality: int | None = None,
    exif_rotate: int = 0,
) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = np.full((height, width, 3), bg_color, dtype=np.uint8)

    # Subtle header border for visual packaging realism
    border_col = (200, 200, 195) if not low_contrast else (210, 210, 210)
    cv2.rectangle(img, (30, 30), (width - 30, height - 30), border_col, 3)

    for text, origin, scale, thickness in lines:
        cv2.putText(
            img,
            text,
            origin,
            cv2.FONT_HERSHEY_SIMPLEX,
            scale,
            text_color,
            thickness,
            cv2.LINE_AA,
        )

    if glare_rect is not None:
        x1, y1, x2, y2 = glare_rect
        overlay = img.copy()
        cv2.rectangle(overlay, (x1, y1), (x2, y2), (255, 255, 255), -1)
        # Severe specular glare washout blowing out printed detail
        img = cv2.addWeighted(overlay, 0.96, img, 0.04, 0)

    if blur_ksize >= 3 and blur_ksize % 2 == 1:
        img = cv2.GaussianBlur(img, (blur_ksize, blur_ksize), 0)

    if exif_rotate in (90, 180, 270):
        # Store rotated pixel buffer with EXIF orientation tag so exif_transpose restores upright
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(rgb)
        if exif_rotate == 90:
            # 6 = Rotate 90 CW to view upright -> store rotated 90 CCW (270)
            rotated = pil_img.rotate(90, expand=True)
            exif_val = 6
        elif exif_rotate == 180:
            rotated = pil_img.rotate(180, expand=True)
            exif_val = 3
        else:
            rotated = pil_img.rotate(270, expand=True)
            exif_val = 8
        exif = rotated.getexif()
        exif[274] = exif_val
        rotated.save(str(path), format="JPEG", quality=jpeg_quality or 92, exif=exif)
        return path

    if jpeg_quality is not None or path.suffix.lower() in {".jpg", ".jpeg"}:
        cv2.imwrite(str(path), img, [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_quality or 92])
    else:
        cv2.imwrite(str(path), img)
    return path


def build_corpus() -> Dict[str, Any]:
    CORPUS_DIR.mkdir(parents=True, exist_ok=True)
    cases: List[Dict[str, Any]] = []

    def add_case(
        case_id: str,
        name: str,
        category: str,
        pack_format: str,
        panels_spec: List[Dict[str, Any]],
        expected_fields: Dict[str, Any],
        expected_rule_outcomes: Dict[str, str],
        tags: List[str],
        pdp_dims: Dict[str, Any] | None = None,
    ):
        case_dir = CORPUS_DIR / case_id
        assets = []
        for pspec in panels_spec:
            out_path = case_dir / pspec["filename"]
            _draw_panel(
                out_path,
                width=pspec.get("width", 1200),
                height=pspec.get("height", 900),
                bg_color=pspec.get("bg_color", (245, 245, 242)),
                text_color=pspec.get("text_color", (25, 25, 25)),
                lines=pspec["lines"],
                blur_ksize=pspec.get("blur_ksize", 0),
                glare_rect=pspec.get("glare_rect"),
                low_contrast=pspec.get("low_contrast", False),
                jpeg_quality=pspec.get("jpeg_quality"),
                exif_rotate=pspec.get("exif_rotate", 0),
            )
            assets.append(
                {
                    "assetId": f"{case_id}_{pspec['panel']}",
                    "panel": pspec["panel"],
                    "filePath": str(out_path.relative_to(MANIFEST_PATH.parent)).replace("\\", "/"),
                }
            )
        cases.append(
            {
                "caseId": case_id,
                "name": name,
                "category": category,
                "packFormat": pack_format,
                "tags": tags,
                "pdpDimensions": pdp_dims,
                "assets": assets,
                "expectedFields": expected_fields,
                "expectedRuleOutcomes": expected_rule_outcomes,
            }
        )

    # 1-12: Compliant multi-panel retail packages across cartons, pouches, bottles, stationery
    compliant_templates = [
        ("PKG-001", "Haldiram Golden Mixture 150g", "snacks", "Stand-Up Pouch", "50.00", "150 g", 150, "g", "HALDIRAM SNACKS PVT LTD, NOIDA - 201301", "India", "1800-102-1234 care@haldirams.in"),
        ("PKG-002", "Tata Tea Gold 250g", "beverages", "Tuck-End Carton", "185.00", "250 g", 250, "g", "TATA CONSUMER PRODUCTS LTD, KOLKATA - 700001", "India", "1800-345-1720 care@tataconsumer.com"),
        ("PKG-003", "Parle-G Gold Biscuits 1 kg", "bakery", "Flow Wrapper", "130.00", "1 kg", 1, "kg", "PARLE PRODUCTS PVT LTD, MUMBAI - 400057", "India", "1800-222-345 cs@parle.biz"),
        ("PKG-004", "Dabur Honey Bottle 500 g", "grocery", "Cylindrical Bottle", "245.00", "500 g", 500, "g", "DABUR INDIA LTD, GHAZIABAD - 201010", "India", "1800-103-1644 daburcares@dabur.com"),
        ("PKG-005", "Tropicana Orange Juice 1 L", "beverages", "Aseptic Brick", "125.00", "1 L", 1, "l", "PEPSICO INDIA HOLDINGS PVT LTD, GURUGRAM - 122002", "India", "1800-224-020 consumer@pepsico.com"),
        ("PKG-006", "Nivea Soft Cream 200 ml", "personal_care", "Cylindrical Jar", "299.00", "200 ml", 200, "ml", "BEIERSDORF INDIA PVT LTD, MUMBAI - 400093", "India", "022-4069-0900 care@nivea.in"),
        ("PKG-007", "Reynolds Trimax Gel Pen 5 N", "stationery", "Blister Card", "225.00", "5 N", 5, "N", "REYNOLDS PENS INDIA PVT LTD, CHENNAI - 600001", "India", "1800-209-1234 care@reynoldspens.in"),
        ("PKG-008", "Classmate Notebook Single Pack", "stationery", "Shrink Sleeve", "65.00", "1 N", 1, "N", "ITC LIMITED EDUCATION STATIONERY, CHENNAI - 600032", "India", "1800-425-3242 classmate@itc.in"),
        ("PKG-009", "Surf Excel Matic Liquid 500 ml", "home_care", "Stand-Up Pouch", "115.00", "500 ml", 500, "ml", "HINDUSTAN UNILEVER LTD, MUMBAI - 400099", "India", "1800-102-2221 lever.care@unilever.com"),
        ("PKG-010", "Amul Butter Carton 100 g", "dairy", "Tuck-End Carton", "60.00", "100 g", 100, "g", "GCMMF LTD, ANAND - 388001", "India", "1800-258-3333 gcmmf@amul.coop"),
        ("PKG-011", "Apsara Extra Dark Pencils 10 N", "stationery", "Tuck-End Carton", "80.00", "10 N", 10, "N", "HINDUSTAN PENCILS PVT LTD, MUMBAI - 400001", "India", "022-22614505 care@hindustanpencils.com"),
        ("PKG-012", "MTR Sambar Masala 100 g", "spices", "Tuck-End Carton", "72.00", "100 g", 100, "g", "ORKLA INDIA PVT LTD, BENGALURU - 560099", "India", "1800-425-4411 feedback@mtrfoods.com"),
    ]

    for cid, name, cat, pfmt, mrp, qty_str, qty_num, qty_unit, mfr, coo, care in compliant_templates:
        add_case(
            cid,
            name,
            cat,
            pfmt,
            [
                {
                    "panel": "front",
                    "filename": "front.png",
                    "lines": [
                        (name.upper(), (80, 220), 1.15, 3),
                        (f"NET QUANTITY: {qty_str}", (80, 620), 1.1, 2),
                    ],
                },
                {
                    "panel": "back",
                    "filename": "back.png",
                    "lines": [
                        (f"MRP Rs. {mrp} (INCL. OF ALL TAXES)", (70, 180), 1.05, 2),
                        (f"NET QTY: {qty_str}", (70, 310), 1.05, 2),
                        (f"MFD BY: {mfr}", (70, 450), 0.78, 2),
                        (f"COUNTRY OF ORIGIN: {coo.upper()}", (70, 590), 0.95, 2),
                        (f"CONSUMER CARE: {care}", (70, 730), 0.82, 2),
                    ],
                },
            ],
            expected_fields={
                "mrp": float(mrp),
                "net_quantity": {"value": qty_num, "unit": qty_unit},
                "manufacturer_pin": mfr.split("-")[-1].strip(),
                "country_of_origin": coo,
                "consumer_care": True,
            },
            expected_rule_outcomes={
                "LM-MRP-001": "compliant",
                "LM-QTY-002": "compliant",
                "LM-MFR-003": "compliant",
                "LM-CARE-004": "compliant",
                "LM-COO-005": "compliant",
                "BR-CONT-102": "compliant",
                "LM-FONT-006": "not_evaluated",
            },
            tags=["compliant", "multi_panel", pfmt.lower().replace(" ", "_")],
            pdp_dims={"pdpWidth": 110, "pdpHeight": 165, "unit": "mm"},
        )

    # 13-16: Complementary 3-panel distributions (qty on front, MRP+MFR on back, COO+Care on side)
    for idx, (cid, name, mrp, qty_str, qty_num, qty_unit, pin) in enumerate([
        ("PKG-013", "Kissan Tomato Ketchup 500 g", "120.00", "500 g", 500, "g", "400099"),
        ("PKG-014", "Maggi Masala Noodles 280 g", "56.00", "280 g", 280, "g", "122002"),
        ("PKG-015", "Colgate Dental Cream 150 g", "98.00", "150 g", 150, "g", "400076"),
        ("PKG-016", "Dettol Antiseptic Liquid 250 ml", "145.00", "250 ml", 250, "ml", "122002"),
    ]):
        add_case(
            cid,
            name,
            "fmcg",
            "Tuck-End Carton",
            [
                {
                    "panel": "front",
                    "filename": "front.png",
                    "lines": [
                        (name.upper(), (80, 200), 1.15, 3),
                        (f"NET WEIGHT: {qty_str}", (80, 620), 1.1, 2),
                    ],
                },
                {
                    "panel": "back",
                    "filename": "back.png",
                    "lines": [
                        (f"MRP Rs. {mrp} (INCLUSIVE OF ALL TAXES)", (70, 240), 1.0, 2),
                        (f"PACKED BY: BUSTD PACKERS LTD, PLOT 9, PIN - {pin}", (70, 480), 0.8, 2),
                    ],
                },
                {
                    "panel": "side",
                    "filename": "side.png",
                    "lines": [
                        ("COUNTRY OF ORIGIN: INDIA", (70, 280), 1.0, 2),
                        ("CUSTOMER CARE: 1800-111-4444 help@brand.in", (70, 520), 0.85, 2),
                    ],
                },
            ],
            expected_fields={
                "mrp": float(mrp),
                "net_quantity": {"value": qty_num, "unit": qty_unit},
                "manufacturer_pin": pin,
                "country_of_origin": "India",
                "consumer_care": True,
            },
            expected_rule_outcomes={
                "LM-MRP-001": "compliant",
                "LM-QTY-002": "compliant",
                "LM-MFR-003": "compliant",
                "LM-CARE-004": "compliant",
                "LM-COO-005": "compliant",
            },
            tags=["three_panel_complementary"],
        )

    # 17-20: Statutory Non-Compliance Cases (missing tax clause, missing PIN, non-SI unit)
    add_case(
        "PKG-017",
        "Snack Pack Missing Tax Clause",
        "snacks",
        "Flow Wrapper",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 40.00", (80, 180), 1.2, 2),
                    ("NET QUANTITY: 90 g", (80, 320), 1.05, 2),
                    ("MFD BY: CRISP FOODS PVT LTD, PUNE - 411001", (80, 470), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-120-9000 care@crisp.in", (80, 740), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 40.0, "net_quantity": {"value": 90, "unit": "g"}, "manufacturer_pin": "411001", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "potential_non_compliance", "LM-QTY-002": "compliant", "LM-MFR-003": "compliant"},
        tags=["non_compliance", "missing_tax_clause"],
    )

    add_case(
        "PKG-018",
        "Carton Missing 6-Digit PIN Code",
        "stationery",
        "Tuck-End Carton",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 95.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QTY: 12 N", (80, 320), 1.05, 2),
                    ("MFD BY: ALPHA STATIONERS PVT LTD, INDUSTRIAL AREA CHENNAI", (80, 470), 0.78, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-120-7777 care@alpha.in", (80, 740), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 95.0, "net_quantity": {"value": 12, "unit": "N"}, "manufacturer_pin": None, "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-MFR-003": "potential_non_compliance"},
        tags=["non_compliance", "missing_pin"],
    )

    add_case(
        "PKG-019",
        "Bottle Missing Country of Origin",
        "beverages",
        "Cylindrical Bottle",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 70.00 (INCL. OF ALL TAXES)", (80, 200), 1.05, 2),
                    ("NET QUANTITY: 500 ml", (80, 360), 1.05, 2),
                    ("MFD BY: FRESH DRINKS LTD, BENGALURU - 560001", (80, 520), 0.82, 2),
                    ("CONSUMER CARE: 1800-555-8888 care@fresh.in", (80, 680), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 70.0, "net_quantity": {"value": 500, "unit": "ml"}, "manufacturer_pin": "560001", "country_of_origin": None, "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-COO-005": "review_required"},
        tags=["missing_declaration", "missing_coo"],
    )

    add_case(
        "PKG-020",
        "Partial Consumer Care Missing Email",
        "grocery",
        "Stand-Up Pouch",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 110.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QUANTITY: 500 g", (80, 320), 1.05, 2),
                    ("MFD BY: GRAIN MILLERS PVT LTD, JAIPUR - 302001", (80, 470), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-111-9999", (80, 740), 0.9, 2),
                ],
            }
        ],
        expected_fields={"mrp": 110.0, "net_quantity": {"value": 500, "unit": "g"}, "manufacturer_pin": "302001", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-CARE-004": "review_required"},
        tags=["incomplete_care"],
    )

    # 21-22: Cross-Panel Conflicts
    add_case(
        "PKG-021",
        "Front vs Back Net Quantity Conflict",
        "snacks",
        "Stand-Up Pouch",
        [
            {"panel": "front", "filename": "front.png", "lines": [("CRUNCH MIX", (80, 200), 1.2, 3), ("NET QUANTITY: 150 g", (80, 600), 1.1, 2)]},
            {"panel": "back", "filename": "back.png", "lines": [("MRP Rs. 50.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2), ("NET QUANTITY: 120 g", (80, 320), 1.05, 2), ("MFD BY: SNACK CO, DELHI - 110001", (80, 470), 0.85, 2), ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2), ("CONSUMER CARE: 1800-222-8888 care@snack.in", (80, 740), 0.85, 2)]},
        ],
        expected_fields={"mrp": 50.0, "net_quantity_conflict": True, "manufacturer_pin": "110001", "country_of_origin": "India"},
        expected_rule_outcomes={"LM-QTY-002": "review_required"},
        tags=["conflict", "net_quantity_conflict"],
    )

    add_case(
        "PKG-022",
        "Front vs Back MRP Conflict",
        "stationery",
        "Tuck-End Carton",
        [
            {"panel": "front", "filename": "front.png", "lines": [("MARKER SET", (80, 200), 1.2, 3), ("MRP Rs. 100.00 (INCL. OF ALL TAXES)", (80, 600), 1.0, 2)]},
            {"panel": "back", "filename": "back.png", "lines": [("MRP Rs. 120.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2), ("NET QUANTITY: 4 N", (80, 320), 1.05, 2), ("MFD BY: INK WORKS LTD, MUMBAI - 400001", (80, 470), 0.85, 2), ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2), ("CONSUMER CARE: 1800-333-9999 care@ink.in", (80, 740), 0.85, 2)]},
        ],
        expected_fields={"mrp_conflict": True, "net_quantity": {"value": 4, "unit": "N"}, "manufacturer_pin": "400001", "country_of_origin": "India"},
        expected_rule_outcomes={"LM-MRP-001": "review_required"},
        tags=["conflict", "mrp_conflict"],
    )

    # 23-24: Multi-line Split Declarations
    add_case(
        "PKG-023",
        "Split Multi-Line MRP and Address",
        "grocery",
        "Tuck-End Carton",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 85.00", (80, 160), 1.05, 2),
                    ("(Incl. of all taxes)", (80, 225), 0.95, 2),
                    ("NET QUANTITY: 200 g", (80, 340), 1.05, 2),
                    ("MFD BY: HERITAGE FOODS LTD", (80, 460), 0.85, 2),
                    ("PLOT 4, HYDERABAD - 500 081", (80, 520), 0.85, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 640), 0.95, 2),
                    ("CONSUMER CARE: 1800-444-5555 care@heritage.in", (80, 760), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 85.0, "net_quantity": {"value": 200, "unit": "g"}, "manufacturer_pin": "500081", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-MFR-003": "compliant"},
        tags=["multiline_split", "spaced_pin"],
    )

    add_case(
        "PKG-024",
        "Multipack Compound Net Quantity",
        "stationery",
        "Blister Card",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 90.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QTY: 10 Pencils + 1 Eraser + 1 Sharpener", (80, 320), 0.9, 2),
                    ("MFD BY: STUDENT SUPPLIES PVT LTD, CHENNAI - 600002", (80, 470), 0.78, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-888-1111 care@student.in", (80, 740), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 90.0, "net_quantity": {"value": 10, "unit": "N"}, "manufacturer_pin": "600002", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-QTY-002": "compliant"},
        tags=["multipack"],
    )

    # 25-27: Degraded Quality / Blur / Specular Glare / Low Contrast (Abstention Tests)
    add_case(
        "PKG-025",
        "Severe Gaussian Blur Degradation",
        "snacks",
        "Stand-Up Pouch",
        [
            {
                "panel": "back",
                "filename": "back.jpg",
                "blur_ksize": 19,
                "jpeg_quality": 45,
                "lines": [
                    ("MRP Rs. 35.00 (INCL. OF ALL TAXES)", (80, 200), 1.0, 2),
                    ("NET QUANTITY: 75 g", (80, 350), 1.0, 2),
                    ("MFD BY: BLURRY PACKS LTD, SURAT - 395001", (80, 500), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 640), 0.95, 2),
                    ("CONSUMER CARE: 1800-999-0000 care@blur.in", (80, 770), 0.82, 2),
                ],
            }
        ],
        expected_fields={"degraded": True},
        expected_rule_outcomes={"expect_no_false_violation": True},
        tags=["degraded", "blur_warning"],
    )

    add_case(
        "PKG-026",
        "Reflective Foil Glare Over Consumer Care",
        "snacks",
        "Stand-Up Pouch",
        [
            {
                "panel": "back",
                "filename": "back.jpg",
                "glare_rect": (40, 620, 1160, 860),
                "lines": [
                    ("MRP Rs. 55.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QUANTITY: 140 g", (80, 320), 1.05, 2),
                    ("MFD BY: FOIL SNACKS PVT LTD, INDORE - 452001", (80, 470), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 565), 0.95, 2),
                    ("CONSUMER CARE: 1800-321-6543 care@foil.in", (80, 745), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 55.0, "net_quantity": {"value": 140, "unit": "g"}, "manufacturer_pin": "452001", "country_of_origin": "India"},
        expected_rule_outcomes={"LM-CARE-004": "review_required"},
        tags=["reflective_glare", "abstention"],
    )

    add_case(
        "PKG-027",
        "Low Contrast Gray-on-Gray Substrate",
        "personal_care",
        "Tuck-End Carton",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "bg_color": (215, 215, 215),
                "text_color": (158, 158, 158),
                "low_contrast": True,
                "lines": [
                    ("MRP Rs. 160.00 (INCL. OF ALL TAXES)", (80, 200), 1.05, 2),
                    ("NET QUANTITY: 100 ml", (80, 360), 1.05, 2),
                    ("MFD BY: PALE LABS PVT LTD, MUMBAI - 400051", (80, 520), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 660), 0.95, 2),
                ],
            }
        ],
        expected_fields={"low_contrast": True},
        expected_rule_outcomes={"BR-CONT-102": "potential_non_compliance"},
        tags=["low_contrast"],
    )

    # 28-29: EXIF Auto-Rotation & Oversized >2000px High-Res Captures
    add_case(
        "PKG-028",
        "EXIF Rotated 90deg Smartphone Proof",
        "grocery",
        "Stand-Up Pouch",
        [
            {
                "panel": "back",
                "filename": "back_rotated.jpg",
                "exif_rotate": 90,
                "lines": [
                    ("MRP Rs. 75.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QUANTITY: 250 g", (80, 320), 1.05, 2),
                    ("MFD BY: ORIENTATION TEST CO, KOCHI - 682001", (80, 470), 0.82, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-400-5000 care@orient.in", (80, 740), 0.85, 2),
                ],
            }
        ],
        expected_fields={"mrp": 75.0, "net_quantity": {"value": 250, "unit": "g"}, "manufacturer_pin": "682001", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-QTY-002": "compliant"},
        tags=["exif_rotated"],
    )

    add_case(
        "PKG-029",
        "Oversized 2600x1800 High-Res Dieline",
        "beverages",
        "Aseptic Brick",
        [
            {
                "panel": "back",
                "filename": "back_hires.png",
                "width": 2600,
                "height": 1800,
                "lines": [
                    ("MRP Rs. 110.00 (INCL. OF ALL TAXES)", (160, 360), 2.1, 4),
                    ("NET QUANTITY: 1 L", (160, 640), 2.1, 4),
                    ("MFD BY: HIRES BEVERAGES LTD, HYDERABAD - 500001", (160, 940), 1.6, 3),
                    ("COUNTRY OF ORIGIN: INDIA", (160, 1220), 1.9, 3),
                    ("CONSUMER CARE: 1800-700-8000 care@hires.in", (160, 1480), 1.7, 3),
                ],
            }
        ],
        expected_fields={"mrp": 110.0, "net_quantity": {"value": 1, "unit": "l"}, "manufacturer_pin": "500001", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-QTY-002": "compliant"},
        tags=["oversized_downscale"],
    )

    # 30-32: Multilingual / Regional Prefixed Labels + Low-Resolution Warning
    add_case(
        "PKG-030",
        "Bilingual Prefixed Declaration Format",
        "grocery",
        "Stand-Up Pouch",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MULYA / MRP Rs. 45.00 (INCL. OF ALL TAXES)", (80, 180), 1.0, 2),
                    ("SHUDDH BHAR / NET WEIGHT: 500 g", (80, 320), 1.0, 2),
                    ("NIRMATA / MFD BY: DESI PULSES PVT LTD, BHOPAL - 462001", (80, 470), 0.78, 2),
                    ("COUNTRY OF ORIGIN: INDIA", (80, 610), 0.95, 2),
                    ("GRAHAK SEVA / CONSUMER CARE: 1800-233-4455 care@desi.in", (80, 740), 0.78, 2),
                ],
            }
        ],
        expected_fields={"mrp": 45.0, "net_quantity": {"value": 500, "unit": "g"}, "manufacturer_pin": "462001", "country_of_origin": "India", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-QTY-002": "compliant", "LM-MFR-003": "compliant"},
        tags=["bilingual"],
    )

    add_case(
        "PKG-031",
        "Low-Resolution Thumbnail Proof (<480px)",
        "stationery",
        "Blister Card",
        [
            {
                "panel": "back",
                "filename": "back_lowres.png",
                "width": 420,
                "height": 320,
                "lines": [
                    ("MRP Rs. 20.00 (INCL. OF ALL TAXES)", (20, 70), 0.45, 1),
                    ("NET QTY: 5 N", (20, 130), 0.45, 1),
                    ("MFD BY: MINI PACKS, DELHI - 110002", (20, 190), 0.4, 1),
                    ("COUNTRY OF ORIGIN: INDIA", (20, 250), 0.4, 1),
                ],
            }
        ],
        expected_fields={"low_res": True},
        expected_rule_outcomes={"expect_resolution_warning": True},
        tags=["low_resolution"],
    )

    add_case(
        "PKG-032",
        "Imported Commodity With Foreign Origin",
        "electronics_accessories",
        "Tuck-End Carton",
        [
            {
                "panel": "back",
                "filename": "back.png",
                "lines": [
                    ("MRP Rs. 499.00 (INCL. OF ALL TAXES)", (80, 180), 1.05, 2),
                    ("NET QUANTITY: 1 N", (80, 320), 1.05, 2),
                    ("IMPORTED BY: METRO IMPORTS PVT LTD, MUMBAI - 400013", (80, 470), 0.78, 2),
                    ("COUNTRY OF ORIGIN: VIETNAM", (80, 610), 0.95, 2),
                    ("CONSUMER CARE: 1800-500-6000 support@metroimports.in", (80, 740), 0.82, 2),
                ],
            }
        ],
        expected_fields={"mrp": 499.0, "net_quantity": {"value": 1, "unit": "N"}, "manufacturer_pin": "400013", "country_of_origin": "Vietnam", "consumer_care": True},
        expected_rule_outcomes={"LM-MRP-001": "compliant", "LM-COO-005": "compliant", "LM-MFR-003": "compliant"},
        tags=["imported_commodity"],
    )

    manifest = {
        "schema_version": "1.0",
        "description": "BUSTD M5 Controlled Packaging Evaluation Corpus (32 multi-scenario packages)",
        "totalCases": len(cases),
        "cases": cases,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


if __name__ == "__main__":
    result = build_corpus()
    print(f"Generated {result['totalCases']} evaluation packages at {CORPUS_DIR}")
