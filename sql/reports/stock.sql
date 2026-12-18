-- Остатки по партиям на дату :as_of.
--
-- Остаток партии = её количество − штуки, списанные FIFO в продажи с sale_date <= :as_of.
-- Партии с receipt_date > :as_of на эту дату ещё не существуют.
-- FIFO списывает в продажу только партии с receipt_date <= sale_date, поэтому
-- все учтённые здесь списания относятся к уже существующим на :as_of партиям.
--
-- Параметры: :as_of — 'YYYY-MM-DD'; :product_id — id товара или NULL.
-- Фильтр по маркетплейсу к остатку не применяется: склад общий.

WITH consumed AS (
  -- Списано из каждой партии к дате :as_of. Агрегация до JOIN с receipts — одна строка на партию.
  SELECT a.receipt_id,
         SUM(a.qty) AS qty
  FROM fifo_allocations a
  JOIN sales s ON s.id = a.sale_id
  WHERE s.sale_date <= :as_of
  GROUP BY a.receipt_id
)
SELECT r.id                          AS receipt_id,
       r.product_id                  AS product_id,
       r.receipt_date                AS receipt_date,
       r.unit_cost                   AS unit_cost,
       r.qty - COALESCE(c.qty, 0)    AS qty_left
FROM receipts r
LEFT JOIN consumed c ON c.receipt_id = r.id
WHERE r.receipt_date <= :as_of
  AND (:product_id IS NULL OR r.product_id = :product_id)
  AND r.qty - COALESCE(c.qty, 0) > 0
ORDER BY r.product_id, r.receipt_date, r.id;
