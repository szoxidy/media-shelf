import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanDescription, cleanEbookFilename, mergeEbookMetadata, normalizeCreator, normalizePublisher, normalizeYear } from '../src/domain/ebook-metadata.ts'

test('清洗脱敏文件名中的来源后缀、书名号和双语副标题', () => {
  const result = cleanEbookFilename('【美】林青 - 《雾中花 = Mist Flower》 (Z-Library).epub')
  assert.deepEqual(result, { title: '雾中花', subtitle: 'Mist Flower', creator: '[美] 林青' })
  assert.equal(cleanEbookFilename('合成样本 - 书名 - libgen.li.pdf').title, '合成样本 - 书名')
  assert.equal(cleanEbookFilename('合成样本 (z-library.sk, 1lib.sk, z-lib.sk).epub').title, '合成样本')
  assert.equal(cleanEbookFilename('合成样本（某小组出品）.epub').title, '合成样本')
})

test('长营销括号会移除，短版次括号会保留', () => {
  assert.equal(cleanEbookFilename('示例书（这是一个很长的营销宣传说明文字）.epub').title, '示例书')
  assert.equal(cleanEbookFilename('示例书（第 3 版）.epub').title, '示例书（第 3 版）')
  assert.equal(cleanEbookFilename('示例书（完整全译本）.epub').title, '示例书（完整全译本）')
})

test('支持作者前置、后置、重复作者括号和下划线作者', () => {
  assert.deepEqual(cleanEbookFilename('[英] Alex Stone - 示例书_ 副标题.epub'), { title: '示例书', subtitle: '副标题', creator: '[英] Alex Stone' })
  assert.equal(cleanEbookFilename('示例书 (合成作者 合成作者).pdf').creator, '合成作者')
  assert.equal(cleanEbookFilename('示例书 ([美] 合成作者 著 合成译者 译).epub').creator, '[美] 合成作者 合成译者')
  assert.equal(cleanEbookFilename('示例书_合成作者.epub').creator, '合成作者')
  assert.equal(normalizeCreator('【美】合成作者．甲 • 合成作者'), '[美] 合成作者·甲 · 合成作者')
})

test('元数据年份、出版社和 HTML 简介按边界清洗', () => {
  assert.equal(normalizeYear('0101'), undefined)
  assert.equal(normalizeYear('出版于 2024 年'), '2024')
  assert.equal(normalizePublisher('www.synthetic.example'), undefined)
  assert.equal(cleanDescription('<p>第一段&nbsp;说明</p><p>第二段</p>'), '第一段 说明 第二段')
  assert.equal(cleanDescription('<p>内容</p>', 2), '内容')
  assert.deepEqual(mergeEbookMetadata('原始文件名.epub', { title: '《元数据标题 = Metadata Title》', year: '2023' }), {
    title: '元数据标题', subtitle: 'Metadata Title', year: '2023', creator: undefined, publisher: undefined,
    summary: undefined, cover: undefined, tags: undefined, extractedVersion: 1,
  })
})
